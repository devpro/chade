import type { Run } from './exec.js'
import { isNativeWindows, type Host } from './system.js'

// opens a URL in the desktop browser (Windows browser on WSL) and reports whether launch succeeded
export async function openBrowser(url: string, host: Host, run: Run): Promise<boolean> {
  // invokes rundll32 on Windows because cmd.exe start would parse shell metacharacters in the URL
  if (!host.windows) return (await run('xdg-open', [url], { timeoutMs: 10_000 })).code === 0
  const rundll32 = isNativeWindows(host) ? 'rundll32' : 'rundll32.exe'
  return (await run(rundll32, ['url.dll,FileProtocolHandler', url], { cwd: host.windows.cwd(), timeoutMs: 10_000 })).code === 0
}
