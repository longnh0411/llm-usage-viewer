/// <reference types="vite/client" />

// `process.env.NODE_ENV` trong PwaRegister được Vite thay thế tĩnh lúc build —
// khai báo tối thiểu để tsc pass.
declare const process: { env: { NODE_ENV: 'development' | 'production' } };
