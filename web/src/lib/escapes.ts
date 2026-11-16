// biome-ignore lint/suspicious/noControlCharactersInRegex: escapes are what it's looking for
export const ESCAPE = /\x1b\[([\d;:]*)([\x40-\x7e])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[^[\]]/g

export const plain = (text: string) => (text.includes("\x1b") ? text.replace(ESCAPE, "") : text)
