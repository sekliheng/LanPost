/** The text of a file, put into the bundle when the app is built. */
declare module '*.svg?raw' {
  const text: string;
  export default text;
}

/** The address of a file, or the file itself as a data URL if it is small. */
declare module '*.svg' {
  const url: string;
  export default url;
}
