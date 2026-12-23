// reads the stages of a Dockerfile as plain text, without running anything

export interface Stage {
  // holds the image the stage starts from, with the default values of the arguments, absent for a stage that starts from another one
  image?: string
  from?: Stage
  // holds the last user the stage sets, absent when it sets none
  user?: string
}

export type Values = Map<string, string>

// joins the continued lines and leaves out the comments and the heredocs, whose lines can look like instructions
function instructions(text: string): string[] {
  const found: string[] = []
  let current = ''
  let ends: string | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (ends !== undefined) {
      if (line === ends) ends = undefined
      continue
    }
    if (line === '' || line.startsWith('#')) continue
    if (line.endsWith('\\')) {
      current += `${line.slice(0, -1)} `
      continue
    }
    current += line
    found.push(current)
    if (/^(?:RUN|COPY|ADD)\s/i.test(current)) ends = /<<-?["']?(\w+)/.exec(current)?.[1]
    current = ''
  }
  if (current !== '') found.push(current.trim())
  return found
}

// replaces the variables whose value is known, and leaves the others as they are
export function resolved(text: string, values: Values = new Map()): string {
  return text.replace(/\$(?:\{(\w+)(?::?-([^}]*))?\}|(\w+))/g, (whole, braced: string | undefined, fallback: string | undefined, plain: string | undefined) => {
    return values.get(braced ?? plain ?? '') ?? fallback ?? whole
  })
}

const unquoted = (value: string): string => value.replace(/^(["'])(.*)\1$/, '$2')

// keeps the values that ARG and ENV give, ARG without a value taking the one set before the first stage
function assign(rest: string, values: Values, global: Values): void {
  for (const [, name, value] of rest.matchAll(/([A-Za-z_]\w*)(?:=("[^"]*"|'[^']*'|\S*))?/g)) {
    const given = value === undefined ? global.get(name) : resolved(unquoted(value), values)
    if (given !== undefined) values.set(name, given)
  }
}

function stageOf(rest: string, global: Values, named: Map<string, Stage>): Stage {
  const words = rest.split(/\s+/).filter((word) => !word.startsWith('--'))
  const image = resolved(unquoted(words[0] ?? ''), global)
  const from = named.get(image.toLowerCase())
  const stage: Stage = from ? { from } : { image }
  if (words[1]?.toUpperCase() === 'AS' && words[2]) named.set(words[2].toLowerCase(), stage)
  return stage
}

export function dockerfileStages(text: string): Stage[] {
  const global: Values = new Map()
  const named = new Map<string, Stage>()
  const stages: Stage[] = []
  let values = global
  for (const line of instructions(text)) {
    const [, word, rest] = /^(\w+)\s+(\S.*)$/.exec(line) ?? []
    const instruction = word?.toUpperCase()
    const stage = stages.at(-1)
    if (instruction === 'FROM') {
      stages.push(stageOf(rest, global, named))
      // knows the variable of the images of .NET, which holds the number of their user
      values = new Map([['APP_UID', '1654']])
    } else if (instruction === 'ARG' || instruction === 'ENV') assign(rest, values, global)
    else if (instruction === 'USER' && stage) stage.user = resolved(unquoted(rest.trim()), values)
  }
  return stages
}

// gives the user of a stage, or the one of the stage it starts from
export function userOf(stage: Stage): string | undefined {
  return stage.user ?? (stage.from && userOf(stage.from))
}
