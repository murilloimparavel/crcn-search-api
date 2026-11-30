const { timingSafeEqual } = require('node:crypto');
const { getAmenityNames, getTitle, cleanText } = require('./normalizer');

const PROPERTY_INFO_KINDS = new Set(['condominium', 'apartment']);
const AVAILABILITY_FIELDS = new Set(['callId', 'from', 'to', 'persons', 'property_key', 'amenities', 'page']);

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function authorized(req, token) {
  if (!token) return 'not_configured';
  const match = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (!match) return false;
  const expected = Buffer.from(token);
  const supplied = Buffer.from(match[1]);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function compactAmenities(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map((value) => {
    if (typeof value === 'string') return cleanText(value);
    return cleanText(value?._mstitle?.pt_BR || value?.name || value?.nome || value?.internalName || value?.val || '');
  }).filter(Boolean))].slice(0, 15);
}

function createVoiceAgentRouter({ express, propertyCatalog, staysClient, searchAvailability, token }) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query || {}).length > 0) {
      return res.status(400).json({ success: false, error: { code: 'QUERY_PARAMETERS_NOT_ALLOWED', message: 'Envie os dados no corpo JSON, sem parâmetros na URL.' } });
    }
    const result = authorized(req, token);
    if (result === 'not_configured') {
      return res.status(503).json({ success: false, error: { code: 'VOICE_AGENT_NOT_CONFIGURED', message: 'A integração do agente de voz não está configurada.' } });
    }
    if (!result) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Credencial inválida.' } });
    return next();
  });

  router.post('/property-info', async (req, res) => {
    if (!isObject(req.body) || !PROPERTY_INFO_KINDS.has(req.body.kind)) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_PROPERTY_QUERY', message: 'Informe kind como condominium ou apartment.' } });
    }

    if (req.body.kind === 'condominium') {
      const query = typeof req.body.query === 'string' ? req.body.query.trim() : '';
      const unknownFields = Object.keys(req.body).some((key) => !['kind', 'query', 'callId'].includes(key));
      if (unknownFields || query.length < 2 || query.length > 120) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_PROPERTY_QUERY', message: 'Informe um nome ou trecho de condomínio entre 2 e 120 caracteres.' } });
      }
      try {
        const properties = await propertyCatalog.searchProperties(query, 2);
        const matches = await Promise.all(properties.map(async (property) => {
          const mapping = typeof property.property_key === 'string'
            ? await propertyCatalog.resolvePropertyFilter(property.property_key)
            : null;
          const availabilityFilterUsable = ['hybrid', 'stays_only', 'imob_only'].includes(mapping?.type);
          return {
            property_key: availabilityFilterUsable ? property.property_key : null,
            availability_filter_usable: availabilityFilterUsable,
            name: cleanText(property.nome).slice(0, 160),
            description: cleanText(property.descricao).slice(0, 350),
            city: cleanText(property.cidade).slice(0, 100),
            region: cleanText(property.regiao).slice(0, 100),
            amenities: compactAmenities(property.comodidades).map((item) => item.slice(0, 80)).slice(0, 8),
            provider: property.provedor || 'unknown',
            mapping_status: mapping?.mappingStatus || property.mapping_status || 'unknown'
          };
        }));
        const status = matches.length === 0 ? 'not_confirmed' : matches.length === 1 ? 'candidate' : 'ambiguous';
        return res.json({
          success: true,
          status,
          match_count: matches.length,
          properties: matches,
          instruction: matches.length === 0
            ? 'A consulta não confirmou um condomínio. Não diga que ele não existe; peça outro nome ou encaminhe para conferência.'
            : matches.length > 1
              ? 'Há mais de um condomínio possível. Leia os nomes com clareza e confirme qual a pessoa quer antes de usar uma propriedade em outra consulta.'
            : 'Trate o resultado como candidato. Confirme pelo nome quando houver dúvida. Use property_key somente quando availability_filter_usable for true.'
        });
      } catch {
        return res.status(502).json({ success: false, error: { code: 'PROPERTY_LOOKUP_UNAVAILABLE', message: 'Não foi possível consultar os dados do condomínio agora.' } });
      }
    }

    const unknownFields = Object.keys(req.body).some((key) => !['kind', 'listing_id', 'provider', 'callId'].includes(key));
    const listingId = typeof req.body.listing_id === 'string' ? req.body.listing_id.trim() : '';
    if (unknownFields || req.body.provider !== 'stays' || !/^[A-Za-z0-9_-]{1,100}$/.test(listingId)) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_LISTING_QUERY', message: 'Para consultar um apartamento, informe listing_id exato e provider stays.' } });
    }

    try {
      const listing = await staysClient.getListing(listingId);
      if (!listing || typeof listing !== 'object') {
        return res.status(404).json({ success: false, error: { code: 'LISTING_NOT_FOUND', message: 'A acomodação não foi localizada.' } });
      }
      const property = listing?._idproperty
        ? await staysClient.getProperty(listing._idproperty).catch(() => null)
        : null;
      return res.json({
        success: true,
        status: 'found',
        accommodation: {
          listing_id: cleanText(listing.id || listingId).slice(0, 100),
          name: getTitle(listing).slice(0, 200),
          condominium: cleanText(property?._mstitle?.pt_BR || property?.internalName || '').slice(0, 160),
          city: cleanText(listing?.address?.city || property?.address?.city || '').slice(0, 100),
          capacity: Number(listing?._i_maxGuests) || null,
          bedrooms: Number(listing?._i_rooms) || null,
          beds: Number(listing?._i_beds) || null,
          bathrooms: Number(listing?._f_bathrooms) || null,
          description: cleanText(listing?._mssummary?.pt_BR || listing?._msdesc?.pt_BR).slice(0, 700),
          house_rules: cleanText(listing?._mshouserules?.pt_BR).slice(0, 700),
          amenities: getAmenityNames(listing, []).map((item) => item.slice(0, 80)).slice(0, 10),
          amenities_confirmed: Array.isArray(listing?.amenities),
          booking_url: `https://www.centraldereservascaldas.com.br/pt/apartment/${encodeURIComponent(listing.id || listingId)}`
        },
        instruction: 'Estes são dados descritivos da unidade. Não afirmam disponibilidade, reserva ou condição de pagamento.'
      });
    } catch (error) {
      const status = error.status === 404 ? 404 : 502;
      const code = status === 404 ? 'LISTING_NOT_FOUND' : 'LISTING_LOOKUP_UNAVAILABLE';
      return res.status(status).json({ success: false, error: { code, message: status === 404 ? 'A acomodação não foi localizada.' : 'Não foi possível consultar os dados da acomodação agora.' } });
    }
  });

  router.post('/availability', async (req, res) => {
    if (!isObject(req.body) || Object.keys(req.body).some((key) => !AVAILABILITY_FIELDS.has(key)) || Object.keys(req.query || {}).length > 0) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_SEARCH', message: 'A consulta contém campos não aceitos.' } });
    }
    const { from, to, persons, property_key: propertyKey, amenities, page = 1, callId } = req.body;
    if (!isIsoDate(from) || !isIsoDate(to) || Date.parse(`${to}T00:00:00Z`) <= Date.parse(`${from}T00:00:00Z`)) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_DATES', message: 'Informe check-in e check-out válidos em YYYY-MM-DD.' } });
    }
    if (!Number.isInteger(persons) || persons < 1 || persons > 30) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_GUEST_COUNT', message: 'Informe o total de hóspedes como número inteiro entre 1 e 30.' } });
    }
    if (propertyKey !== undefined && (typeof propertyKey !== 'string' || !/^crcn:[a-z0-9-]{1,100}$/.test(propertyKey))) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_PROPERTY_KEY', message: 'Use somente property_key CRCN retornado pela consulta de condomínio.' } });
    }
    const amenityList = typeof amenities === 'string' ? amenities.split(',').map((item) => item.trim()).filter(Boolean)
      : Array.isArray(amenities) ? amenities : amenities === undefined ? [] : null;
    if (amenityList === null || amenityList.length > 10 || amenityList.some((item) => typeof item !== 'string' || item.trim().length === 0 || item.trim().length > 80)) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_AMENITIES', message: 'Informe até 10 comodidades curtas do catálogo.' } });
    }
    if (!Number.isInteger(page) || page < 1 || page > 100) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_PAGE', message: 'A página deve ser um número inteiro entre 1 e 100.' } });
    }
    if (callId !== undefined && (typeof callId !== 'string' || callId.length > 120)) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_CALL_ID', message: 'Identificador da chamada inválido.' } });
    }

    req.body = { from, to, persons, ...(propertyKey ? { property: propertyKey } : {}), ...(amenityList.length ? { amenities: amenityList } : {}), page, max_results: 3 };
    req.voiceAgentSearch = true;
    return searchAvailability(req, res);
  });

  return router;
}

module.exports = { createVoiceAgentRouter, isIsoDate };
