// declares bundled Markdown imports as plain strings
declare module '*.md' {
  const text: string
  export default text
}
