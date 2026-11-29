/**
 * Look Render Verification Test
 * Renders each of the 6 built-in looks across 3 synthetic test images
 * (bright, dark, high-contrast) at 960x460 via renderOffline, reads pixels,
 * checks luminance/clipping/subject thresholds, and writes docs/LOOK-TEST.md.
 */

import fs from 'fs';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { BUILTIN_LOOKS, validateAndClampLook } from '../src/ui/looks';

interface RenderMetrics {
  lookId: string;
  lookName: string;
  imageName: string;
  colorMode: string;
  meanLuma: number;
  nearWhitePct: number;
  nearBlackPct: number;
  nonWhitePct: number;
  passed: boolean;
  reason: string;
  sample?: string;
}

class CDPClient {
  private ws: WebSocket;
  private id = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event: MessageEvent) => {
      const data = JSON.parse(String(event.data));
      if (data.method === 'Runtime.exceptionThrown') {
        console.error(
          '[BROWSER EXCEPTION]',
          data.params?.exceptionDetails?.exception?.description || data.params?.exceptionDetails?.text
        );
      }
      if (data.id && this.pending.has(data.id)) {
        const p = this.pending.get(data.id)!;
        this.pending.delete(data.id);
        if (data.error) p.reject(new Error(data.error.message));
        else p.resolve(data.result);
      }
    });
  }

  static async connect(wsUrl: string): Promise<CDPClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = (e) => reject(e);
    });
    return new CDPClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const msgId = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(msgId, { resolve, reject });
      this.ws.send(JSON.stringify({ id: msgId, method, params }));
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime.evaluate exception'
      );
    }
    return res?.result?.value as T;
  }

  close(): void {
    this.ws.close();
  }
}

async function runLookRenderTest(): Promise<void> {
  // 1. Validate all built-in looks pass validateAndClampLook
  for (const entry of BUILTIN_LOOKS) {
    const clamped = validateAndClampLook(entry.look);
    if (!clamped) {
      throw new Error(`Built-in look "${entry.name}" failed validateAndClampLook`);
    }
  }
  console.log(`✅ All ${BUILTIN_LOOKS.length} built-in looks pass validateAndClampLook`);

  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Chrome not found at ${chromePath}`);
  }
  if (!fs.existsSync(path.resolve('dist/index.html'))) {
    throw new Error('dist/index.html not found; run npm run build first');
  }

  const previewPort = 4175;
  const cdpPort = 9347;
  const userDataDir = path.resolve('.tmp-cdp-look-test');
  if (fs.existsSync(userDataDir)) {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  const previewProc: ChildProcess = spawn(
    process.execPath,
    [path.resolve('node_modules/vite/bin/vite.js'), 'preview', '--port', String(previewPort), '--strictPort'],
    { stdio: 'pipe' }
  );

  await new Promise((r) => setTimeout(r, 2000));

  const chromeProc: ChildProcess = spawn(chromePath, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    '--no-sandbox',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--window-size=1280,720',
    `http://localhost:${previewPort}/`,
  ]);

  await new Promise((r) => setTimeout(r, 2500));

  let cdp: CDPClient | null = null;
  try {
    const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json`);
    const pages: Array<{ type: string; webSocketDebuggerUrl: string }> = await listRes.json();
    const page = pages.find((p) => p.type === 'page');
    if (!page) throw new Error('No browser page found via CDP');

    cdp = await CDPClient.connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    await cdp.eval(`
      new Promise((resolve) => {
        const check = () => {
          if (window.__driftApp && window.driftEngine) resolve(true);
          else setTimeout(check, 100);
        };
        check();
      })
    `);

    const looksJson = JSON.stringify(BUILTIN_LOOKS);

    const metrics = await cdp.eval<RenderMetrics[]>(`
      (async () => {
        const looks = ${looksJson};
        const engine = window.driftEngine;
        engine.setDebug?.(false);
        const W = 640;
        const H = 360;

        function makeTestScene(kind) {
          const canvas = document.createElement('canvas');
          canvas.width = W;
          canvas.height = H;
          const ctx = canvas.getContext('2d');
          const depth = new Float32Array(W * H);

          if (kind === 'bright') {
            const grad = ctx.createLinearGradient(0, 0, W, H);
            grad.addColorStop(0, '#2a3646');
            grad.addColorStop(1, '#556880');
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, W, H);

            // Bright sunlit subject with smooth photographic falloff
            const rad = ctx.createRadialGradient(W * 0.5, H * 0.46, 12, W * 0.5, H * 0.48, 140);
            rad.addColorStop(0, '#d2c6b6');
            rad.addColorStop(0.5, '#9d8c78');
            rad.addColorStop(1, 'rgba(60, 74, 92, 0)');
            ctx.fillStyle = rad;
            ctx.beginPath();
            ctx.arc(W * 0.5, H * 0.48, 140, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#a6b2c2';
            ctx.fillRect(W * 0.24, H * 0.62, 95, 36);
          } else if (kind === 'dark') {
            ctx.fillStyle = '#07080c';
            ctx.fillRect(0, 0, W, H);

            // Moody dark scene with broad rim-lit subject
            const rad = ctx.createRadialGradient(W * 0.5, H * 0.48, 18, W * 0.5, H * 0.5, 175);
            rad.addColorStop(0, '#b5c2d6');
            rad.addColorStop(0.48, '#53627a');
            rad.addColorStop(1, '#08090d');
            ctx.fillStyle = rad;
            ctx.beginPath();
            ctx.arc(W * 0.5, H * 0.5, 175, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#d4e0f0';
            ctx.lineWidth = 6;
            ctx.beginPath();
            ctx.arc(W * 0.5, H * 0.5, 110, -Math.PI * 0.85, Math.PI * 0.25);
            ctx.stroke();
          } else {
            // high_contrast
            ctx.fillStyle = '#050507';
            ctx.fillRect(0, 0, W, H);

            const rad = ctx.createRadialGradient(W * 0.5, H * 0.48, 10, W * 0.5, H * 0.5, 130);
            rad.addColorStop(0, '#e6ecf5');
            rad.addColorStop(0.45, '#9aa5b5');
            rad.addColorStop(1, '#101218');
            ctx.fillStyle = rad;
            ctx.beginPath();
            ctx.arc(W * 0.5, H * 0.5, 120, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#121318';
            ctx.beginPath();
            ctx.arc(W * 0.47, H * 0.47, 48, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#7c8696';
            ctx.fillRect(W * 0.25, H * 0.28, 65, 140);
          }

          for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
              const dx = (x - W * 0.5) / (W * 0.35);
              const dy = (y - H * 0.5) / (H * 0.45);
              const r = Math.sqrt(dx * dx + dy * dy);
              depth[y * W + x] = Math.max(0.05, Math.min(0.95, 0.88 - r * 0.65));
            }
          }

          return {
            canvas,
            depth: { width: W, height: H, data: depth, provider: 'heuristic', source: 'heuristic' },
          };
        }

        const scenes = [
          { name: 'bright', ...makeTestScene('bright') },
          { name: 'dark', ...makeTestScene('dark') },
          { name: 'high_contrast', ...makeTestScene('high_contrast') },
        ];

        const results = [];
        for (const scene of scenes) {
          engine.setImage(scene.canvas, scene.depth, { count: 160000, targetCount: 160000 });
          await new Promise((r) => setTimeout(r, 1500));
          engine.render();
          for (const entry of looks) {
            engine.applyLook(entry.look, { animate: false });
            const out = engine.renderOffline(1.0, { width: 960, height: 460, fps: 30 });
            const ctx = out.getContext('2d');
            const img = ctx.getImageData(0, 0, 960, 460).data;
            const total = 960 * 460;

            let lumaSum = 0;
            let nearWhite = 0;
            let nearBlack = 0;
            let nonWhite = 0;

            for (let i = 0; i < img.length; i += 4) {
              const r = img[i] / 255;
              const g = img[i + 1] / 255;
              const b = img[i + 2] / 255;
              lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
              if (r >= 0.97 && g >= 0.97 && b >= 0.97) nearWhite++;
              if (r <= 0.05 && g <= 0.05 && b <= 0.05) nearBlack++;
              if (r < 0.95 || g < 0.95 || b < 0.95) nonWhite++;
            }

            const meanLuma = lumaSum / total;
            const nearWhitePct = (nearWhite / total) * 100;
            const nearBlackPct = (nearBlack / total) * 100;
            const nonWhitePct = (nonWhite / total) * 100;

            const cIdx = (230 * 960 + 480) * 4;
            const sample = 'corner=(' + img[0] + ',' + img[1] + ',' + img[2] + ') center=(' + img[cIdx] + ',' + img[cIdx+1] + ',' + img[cIdx+2] + ')';

            let passed = true;
            const failures = [];
            if (entry.look.colorMode === 'ON_WHITE') {
              if (nonWhitePct < 5 || nonWhitePct > 60) {
                passed = false;
                failures.push('nonWhitePct ' + nonWhitePct.toFixed(1) + '% outside 5-60%');
              }
            } else {
              if (meanLuma < 0.06 || meanLuma > 0.5) {
                passed = false;
                failures.push('meanLuma ' + meanLuma.toFixed(3) + ' outside 0.06-0.50');
              }
              if (nearWhitePct >= 6) {
                passed = false;
                failures.push('nearWhite ' + nearWhitePct.toFixed(2) + '% >= 6%');
              }
              if (nearBlackPct <= 25) {
                passed = false;
                failures.push('nearBlack ' + nearBlackPct.toFixed(1) + '% <= 25%');
              }
            }

            results.push({
              lookId: entry.id,
              lookName: entry.name,
              imageName: scene.name,
              colorMode: entry.look.colorMode,
              meanLuma,
              nearWhitePct,
              nearBlackPct,
              nonWhitePct,
              passed,
              reason: passed ? 'OK' : failures.join('; '),
              sample,
            });
          }
        }
        return results;
      })()
    `);

    const lines: string[] = [
      '# Look Render Test Results',
      '',
      'Rendered at `960x460` via `renderOffline` across 3 synthetic scenes (`bright`, `dark`, `high_contrast`).',
      '',
      '- **Additive looks** (`Ink`, `Dust`, `Ember`, `Neon`, `Ghost`): mean luma `0.06–0.50`, near-white (`>= 0.97`) `< 6%`, near-black (`<= 0.05`) `> 25%`.',
      '- **Paper** (`ON_WHITE`): non-white (`any channel < 0.95`) `5–60%`.',
      '',
      '| Look | Image | Palette | Mean Luma | Near-White (%) | Near-Black (%) | Non-White (%) | Result | Notes |',
      '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |',
    ];

    let allPassed = true;
    for (const m of metrics) {
      if (!m.passed) allPassed = false;
      const status = m.passed ? 'PASS' : 'FAIL';
      lines.push(
        `| ${m.lookName} | ${m.imageName} | ${m.colorMode} | ${m.meanLuma.toFixed(3)} | ${m.nearWhitePct.toFixed(2)}% | ${m.nearBlackPct.toFixed(1)}% | ${m.nonWhitePct.toFixed(1)}% | ${status} | ${m.reason} |`
      );
      console.log(
        `${m.passed ? '✅' : '❌'} ${m.lookName.padEnd(6)} [${m.imageName.padEnd(13)}] luma=${m.meanLuma.toFixed(3)} white=${m.nearWhitePct.toFixed(2)}% black=${m.nearBlackPct.toFixed(1)}% nonWhite=${m.nonWhitePct.toFixed(1)}% (${m.reason}) ${m.sample ?? ''}`
      );
    }

    fs.mkdirSync(path.resolve('docs'), { recursive: true });
    fs.writeFileSync(path.resolve('docs/LOOK-TEST.md'), lines.join('\n') + '\n', 'utf8');
    console.log('\nWrote docs/LOOK-TEST.md');

    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    cdp?.close();
    chromeProc.kill('SIGKILL');
    if (process.platform === 'win32' && previewProc.pid) {
      spawn('taskkill', ['/pid', String(previewProc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      previewProc.kill('SIGKILL');
    }
    await new Promise((r) => setTimeout(r, 300));
    try {
      if (fs.existsSync(userDataDir)) {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore Windows file lock on temp profile
    }
  }
  process.exit(process.exitCode ?? 0);
}

runLookRenderTest().catch((err) => {
  console.error(err);
  process.exit(1);
});
