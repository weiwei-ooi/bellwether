// Copied verbatim (imports adjusted) from kleros/kleros-v2 kleros-sdk/src/dataMappings/utils/lambdas.ts
// at commit 040e0c0e02733d284df119a6e42a42fd796bab31. MIT License, Copyright (c) 2021 Kleros. See docs/CREDITS.md.
export const lambdas = {
  // Converts a value to hex representation
  hex: function () {
    return function (text: string, render: (value: string) => string) {
      const originalValueStr = render(text);
      const num = parseInt(originalValueStr, 10);
      if (!isNaN(num)) {
        return "0x" + num.toString(16).toLowerCase();
      }
      return originalValueStr;
    };
  },
};
