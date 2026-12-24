/**
 * 逐行协议拼帧器：设备与桥之间一律使用「一行一个 JSON 对象」的文本协议。
 * 桥只负责拼行与转发，不解释遥测内容，因此渲染端协议校验仍然是唯一权威。
 *
 * @param {{ onLine: (line: string) => void, onOverflow?: (maxBytes: number) => void, maxBytes?: number }} options
 */
export function createLineAssembler({ onLine, onOverflow = undefined, maxBytes = 1_000_000 }) {
  let buffer = '';

  return {
    push(text) {
      buffer += text;
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.length > 0) onLine(line);
        index = buffer.indexOf('\n');
      }
      if (buffer.length > maxBytes) {
        buffer = '';
        onOverflow?.(maxBytes);
      }
    },
    flush() {
      const line = buffer.trim();
      buffer = '';
      if (line.length > 0) onLine(line);
    },
    reset() {
      buffer = '';
    },
  };
}

export function encodeCommandLine(command) {
  return `${JSON.stringify(command)}\n`;
}
