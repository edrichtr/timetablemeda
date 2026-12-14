import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(process.cwd());
const gasDist = join(root, 'gas-dist');
const claspConfigPath = join(root, '.clasp.json');
const globalAuthPath = join(homedir(), '.clasprc.json');
const nodeBinDir = dirname(process.execPath);
const env = {
  ...process.env,
  PATH: `${nodeBinDir};${process.env.PATH || ''}`,
};

function runTool(cmd, args, { allowFail = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    shell: process.platform === 'win32' && /\.cmd$/i.test(cmd),
  });

  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  if (result.status !== 0 && !allowFail) {
    const combined = `${stdout}\n${stderr}`.trim();
    if (/Apps Script API/i.test(combined) || /usersettings/i.test(combined)) {
      throw new Error(
        'Tài khoản Google chưa bật Google Apps Script API. Hãy mở https://script.google.com/home/usersettings -> chuyển "Google Apps Script API" sang ON rồi chạy lại.\n' + combined,
      );
    }
    throw new Error(`Lệnh "${cmd} ${args.join(' ')}" thất bại (code ${result.status}):\n${combined}`);
  }
  return { status: result.status, stdout, stderr, combined: `${stdout}\n${stderr}` };
}

function runClasp(args, opts) {
  const npxCli = join(nodeBinDir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if (existsSync(npxCli)) {
    return runTool(process.execPath, [npxCli, '--yes', '@google/clasp', ...args], opts);
  }
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return runTool(cmd, ['--yes', '@google/clasp', ...args], opts);
}

function parseDeployments(raw) {
  const trimmed = raw.trim();
  const hits = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const idMatch = line.match(/(AKfycb[A-Za-z0-9_-]+)/);
    if (!idMatch) continue;
    const verMatch = line.match(/@(\d+)/);
    hits.push({
      id: idMatch[1],
      version: verMatch ? Number(verMatch[1]) : (/HEAD/i.test(line) ? 'HEAD' : 0),
    });
  }
  return hits;
}

async function main() {
  if (!existsSync(globalAuthPath)) {
    console.error('Chưa đăng nhập clasp (~/.clasprc.json chưa tồn tại). Hãy chạy: npx --yes @google/clasp login');
    process.exit(1);
  }

  console.log('1. Đang build bundle Google Apps Script...');
  runTool(process.execPath, ['scripts/build.mjs']);

  await mkdir(gasDist, { recursive: true });
  await copyFile(join(root, 'scripts/google-form-checklist.gs'), join(gasDist, 'Code.gs'));
  await copyFile(join(root, 'scripts/appsscript.json'), join(gasDist, 'appsscript.json'));

  if (!existsSync(claspConfigPath)) {
    console.log('2. Đang tạo project Google Apps Script mới ("MeDa Automation & Zalo Proxy")...');
    const created = runClasp(['create-script', '--type', 'standalone', '--title', 'MeDa Automation & Zalo Proxy', '--rootDir', 'gas-dist']);
    if (created.stdout.trim()) console.log(created.stdout.trim());
  }

  const claspCfg = JSON.parse(await readFile(claspConfigPath, 'utf8'));
  if (claspCfg.rootDir !== 'gas-dist') {
    claspCfg.rootDir = 'gas-dist';
    await writeFile(claspConfigPath, JSON.stringify(claspCfg, null, 2) + '\n', 'utf8');
  }
  const scriptId = claspCfg.scriptId;

  console.log('3. Đang push Code.gs & appsscript.json lên Apps Script...');
  const pushed = runClasp(['push', '--force']);
  if (pushed.stdout.trim()) console.log(pushed.stdout.trim());

  console.log('4. Đang kiểm tra & deploy Web App (quyền Anyone)...');
  const listed = runClasp(['list-deployments'], { allowFail: true });
  const existing = parseDeployments(listed.stdout || listed.combined);
  const targetDeployment = existing.find(d => typeof d.version === 'number' && d.version >= 1);

  const deployArgs = targetDeployment
    ? ['deploy', '-i', targetDeployment.id, '-d', 'MeDa Zalo Proxy & Automation']
    : ['deploy', '-d', 'MeDa Zalo Proxy & Automation'];

  const deployed = runClasp(deployArgs);
  if (deployed.stdout.trim()) console.log(deployed.stdout.trim());

  let deploymentId = targetDeployment?.id || '';
  const matchId = deployed.combined.match(/(AKfycb[A-Za-z0-9_-]+)/);
  if (matchId) {
    deploymentId = matchId[1];
  } else {
    const afterList = runClasp(['list-deployments'], { allowFail: true });
    const afterParsed = parseDeployments(afterList.stdout || afterList.combined);
    const newest = [...afterParsed].reverse().find(d => typeof d.version === 'number' && d.version >= 1);
    if (newest) deploymentId = newest.id;
  }

  if (!deploymentId) {
    throw new Error('Đã deploy nhưng không trích xuất được Deployment ID từ clasp.');
  }

  const execUrl = `https://script.google.com/macros/s/${deploymentId}/exec`;
  const editorUrl = `https://script.google.com/home/projects/${scriptId}/edit`;
  console.log('\nWEB_APP_URL=' + execUrl);
  console.log('APPS_SCRIPT_EDITOR=' + editorUrl);

  console.log('5. Đang kiểm tra sống URL /exec (doGet health check)...');
  try {
    const res = await fetch(execUrl, { redirect: 'follow' });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    if (res.ok && json?.ok === true && json?.data?.service === 'meda-zalo-proxy') {
      console.log('HEALTH_CHECK=OK', JSON.stringify(json));
      console.log('WORKER_STATUS=' + JSON.stringify(json.data.worker || {}));
      if (json.data.hasBotToken && json.data.hasChatId && (!json.data.worker?.enabled || json.data.worker?.intervalMinutes !== 5)) {
        console.log('6. Đang kích hoạt tự động worker nền 24/7 trên Apps Script...');
        try {
          const actRes = await fetch(execUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'workerControl',
              mode: 'enable',
              secret: process.env.MEDA_WEBHOOK_SECRET || undefined,
            }),
            redirect: 'follow',
          });
          const actText = await actRes.text();
          let actJson = null;
          try { actJson = JSON.parse(actText); } catch { /* ignore */ }
          if (actRes.ok && actJson?.ok) {
            console.log('WORKER_ACTIVATED=OK', JSON.stringify(actJson.data));
          } else {
            console.log('WORKER_ACTIVATED=WARN (HTTP ' + (actJson?.status || actRes.status) + ')', actJson?.error || actText.slice(0, 200));
          }
        } catch (actErr) {
          console.log('WORKER_ACTIVATED=ERR', actErr?.message || actErr);
        }
      }
    } else if (res.status === 403 || /<!DOCTYPE|<html/i.test(text)) {
      console.log('HEALTH_CHECK=AUTH_REQUIRED (HTTP ' + res.status + ') — Với project mới, hãy mở Editor ở link trên -> Triển khai > Quản lý các tệp triển khai > Chỉnh sửa -> Triển khai & bấm Xem lại quyền (Cho phép) 1 lần đầu để kích hoạt quyền Anyone.');
    } else {
      console.log('HEALTH_CHECK=HTTP_' + res.status, text.slice(0, 250));
    }
  } catch (err) {
    console.log('HEALTH_CHECK=ERR', err?.message || err);
  }
}

main().catch(err => {
  console.error(err?.message || err);
  process.exit(1);
});
