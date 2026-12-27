const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";
const LENGTH = 16;

export const newInviteCode = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(LENGTH)),
    (byte) => LETTERS[byte % LETTERS.length],
  ).join("");

const SHAPE = new RegExp(`^[${LETTERS}]{${LENGTH}}$`);

export const isInviteCode = (text: string) => SHAPE.test(text);
