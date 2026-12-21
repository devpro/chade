import { NOT_FOUND, type Run } from '../src/exec.js'

export interface PuppetAnswers {
  // holds the full path to the fake Puppet binary
  path: string
  // tells where bash finds it: in a new terminal of the user, which reads ~/.bashrc, or on the PATH of chade only
  shell?: 'terminal' | 'path'
  // holds the Ruby gem bin directory returned by fake ruby
  gems?: string
  modulepath: string
  report: string
  userHome: string
}

// answers as bash, Ruby and Puppet do, so that a test sets every folder that Puppet gives, and none is a default of chade
export function fakePuppet(answers: PuppetAnswers): Run {
  return async (command, args) => {
    if (command === 'bash' && args[1] === 'command -v puppet') {
      const found = answers.shell === (args[0] === '-ic' ? 'terminal' : 'path')
      return found ? { code: 0, stdout: `${answers.path}\n`, stderr: '' } : { code: 1, stdout: '', stderr: '' }
    }
    if (command === 'ruby' && answers.gems !== undefined) return { code: 0, stdout: `${answers.gems}\n/usr/local/bin\n`, stderr: '' }
    if (command !== answers.path) return { code: NOT_FOUND, stdout: '', stderr: '' }
    if (args[0] === '--version') return { code: 0, stdout: '8.34.0\n', stderr: '' }
    if (args.join(' ') === 'config print modulepath') return { code: 0, stdout: `${answers.modulepath}\n`, stderr: '' }
    if (args.join(' ') === 'config print lastrunreport') return { code: 0, stdout: `${answers.report}\n`, stderr: '' }
    if (args[0] === 'facts') return { code: 0, stdout: JSON.stringify({ user_home: answers.userHome }), stderr: '' }
    return { code: 1, stdout: '', stderr: `unexpected: ${args.join(' ')}` }
  }
}
