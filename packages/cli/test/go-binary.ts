// builds a minimal Go 1.18+ binary buffer with build-info header and boundary markers
export function goBinary(module: string, version: string): Buffer {
  const text = (value: Buffer): Buffer => Buffer.concat([Buffer.from(value.length < 128 ? [value.length] : [(value.length & 0x7f) | 0x80, value.length >> 7]), value])
  const header = Buffer.alloc(32)
  header.write('\xff Go buildinf:', 'latin1')
  header[15] = 2
  const modules = Buffer.concat([Buffer.alloc(16, 1), Buffer.from(`path\t${module}/cmd/tool\nmod\t${module}\t${version}\th1:abc=\n`), Buffer.alloc(16, 2)])
  return Buffer.concat([Buffer.alloc(64), header, text(Buffer.from('go1.26.4')), text(modules)])
}
