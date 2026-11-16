export const estimateTokens=(text:string)=>Math.ceil(Buffer.byteLength(text,'utf8')/3);
