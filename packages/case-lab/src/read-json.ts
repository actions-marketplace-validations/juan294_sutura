/** Read untrusted HTTP bodies without buffering an unbounded response. */
export async function readJson(response: Response, maxBytes: number, finalLf = false): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new SyntaxError('Empty body');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function decode(value?: Uint8Array<ArrayBuffer>) {
    try { return decoder.decode(value, { stream: !!value }); }
    catch { throw new SyntaxError('Invalid UTF-8'); }
  }
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxBytes && !(finalLf && bytes === maxBytes + 1 && value.at(-1) === 10)) {
        throw new SyntaxError('Oversized response');
      }
      text += decode(value);
    }
    return JSON.parse(text + decode());
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  }
}
