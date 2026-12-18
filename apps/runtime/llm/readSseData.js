async function* readSseData(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let data = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let match;
    while ((match = /\r\n|\n|\r(?!$)/.exec(buffer))) {
      const line = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      if (line || !data.length) continue;
      yield data.join('\n');
      data = [];
    }
  }
}

module.exports = { readSseData };
