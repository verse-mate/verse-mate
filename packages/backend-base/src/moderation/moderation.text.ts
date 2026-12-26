export const tidy = (text: string) => text.replaceAll("\u0000", "").trim();

export const lengthOf = (text: string) => [...text].length;
