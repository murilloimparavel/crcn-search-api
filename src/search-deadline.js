// Reserve transport time inside the CRM tool's 25-second read timeout.
function searchDeadline(ms = 21000) {
  const end = Date.now() + ms;
  async function wait(operation) {
    let timer;
    try {
      return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Search deadline exceeded'),
          { code: 'SEARCH_DEADLINE' })), Math.max(0, end - Date.now()));
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  return { wait, end };
}

module.exports = { searchDeadline };
