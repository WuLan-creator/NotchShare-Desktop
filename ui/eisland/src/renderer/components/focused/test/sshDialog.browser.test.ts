/* eIsland · GPL-3.0-or-later. */
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {expect,it} from 'vitest';

// Opt in on a host with Playwright Chromium (or set NOTCH_QA_BROWSER to a Chromium executable).
it.runIf(process.env.NOTCH_QA_SSH_DIALOG==='1')('operates the SSH dialog with keyboard focus, cancellation, remounts and late bridge replies',async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.NOTCH_QA_BROWSER||undefined});
  try{
    const page=await browser.newPage({viewport:{width:360,height:320}});
    page.setDefaultTimeout(4500);
    const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
    const {outputFiles}=await build({
      stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
        import React,{StrictMode} from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import './src/renderer/styles/settings/modules/settings-layout.css';
        import Page from './src/renderer/components/focused/SshStatusPage';
        const sample={at:Date.now(),cpu:21,memory:{used:512,total:1024},swap:{used:0,total:0},load:[1,2,3],uptime:61,disks:[],processes:[]};
        const ok=result=>({ok:true,result});const hosts=[],calls={pick:0,inspect:0,connect:0,release:0};let saved;
        const waitFor=kind=>new Promise(r=>{window.finish=()=>r()});
        window.notchCandidate={sshStatus:{
          view:async()=>ok({hosts:[...hosts]}),read:async()=>ok(sample),
          chooseKey:async()=>{calls.pick++;await waitFor();return ok({keyRef:'ref',label:'/not-displayed/demo.key'})},
          inspect:async fields=>{calls.inspect++;saved=fields;await waitFor();return ok({ticket:'one',algorithm:'ed25519',fingerprint:'SHA256:ONE'})},
          connect:async()=>{calls.connect++;await waitFor();hosts.push({id:'first',host:saved.host,port:saved.port,user:saved.user});return ok({id:'first',sample})},
          releaseKey:async()=>{calls.release++;return ok(true)}
        }};
        const root=createRoot(document.getElementById('root'));
        window.draw=show=>flushSync(()=>root.render(<StrictMode>{show?<Page/>:<p>Other page</p>}</StrictMode>));
        window.calls=calls;window.draw(true);`},
      bundle:true,write:false,outfile:'ssh.js',platform:'browser',jsx:'automatic',format:'iife',
      plugins:[{name:'test-translations',setup(b){
        b.onResolve({filter:/^react-i18next$/},()=>({path:'translations',namespace:'mock'}));
        b.onLoad({filter:/.*/,namespace:'mock'},()=>({resolveDir:process.cwd(),
          contents:"import zh from './i18n/zh-CN.json';export const useTranslation=()=>({i18n:{language:'zh-CN'},t:k=>k.split('.').reduce((v,p)=>v?.[p],zh)??k})"}));
      }}],
    });
    await page.setContent('<html lang="zh-CN"><style>*{box-sizing:border-box}body{margin:0}#root{height:100dvh;display:flex}</style><body><div id="root"></div></body></html>');
    await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css'))!.text});
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js'))!.text});
    const field=(k:string)=>page.locator('[data-ssh-'+k+']');
    const away=()=>page.evaluate('window.draw(false)'),back=()=>page.evaluate('window.draw(true)'),finish=()=>page.evaluate('window.finish()');
    await field('empty').waitFor();expect((await field('page').innerText()).trim().split(/\s+/)).toEqual(['未连接服务器','服务器设置']);
    for(const [width,height] of [[360,320],[560,400]]){
      await page.setViewportSize({width,height});
      const offset=await field('page').evaluate(el=>{
        const panel=el.getBoundingClientRect(),label=el.querySelector('[data-ssh-empty]')!.getBoundingClientRect(),
          button=el.querySelector('[data-ssh-open-setup]')!.getBoundingClientRect(),cx=(panel.left+panel.right)/2;
        return Math.max(Math.abs((label.left+label.right)/2-cx),Math.abs((button.left+button.right)/2-cx),
          Math.abs((label.top+button.bottom-panel.top-panel.bottom)/2));
      });
      expect(offset).toBeLessThanOrEqual(2);
    }
    await page.setViewportSize({width:360,height:320});
    await field('open-setup').click();const dialog=page.getByRole('dialog',{name:'接入 Linux 服务器'});
    expect(await dialog.evaluate(el=>el.matches(':modal'))).toBe(true);
    expect(await field('host').evaluate(el=>el===document.activeElement)).toBe(true);
    await field('host').fill('reader@two.example:2200');await field('key').click();
    await away();await back();await field('pending').waitFor();expect(await field('pending').getAttribute('data-ssh-pending')).toBe('picker');
    await field('close-setup').click();await finish();await field('empty').waitFor();
    expect(await field('dialog').count()).toBe(0);
    await field('open-setup').click();expect(await field('key-label').innerText()).toBe('demo.key');
    expect(await field('host').inputValue()).toBe('two.example');expect(await field('user').inputValue()).toBe('reader');
    expect(await field('port').inputValue()).toBe('2200');
    await field('discard').focus();await page.keyboard.press('Tab');expect(await field('close-setup').evaluate(el=>el===document.activeElement)).toBe(true);
    await page.keyboard.press('Shift+Tab');expect(await field('discard').evaluate(el=>el===document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    expect(await field('open-setup').evaluate(el=>el===document.activeElement)).toBe(true);
    await field('open-setup').click();await field('inspect').click();await away();await finish();await back();
    expect(await field('fingerprint').innerText()).toBe('SHA256:ONE');
    await field('trust').click();await away();await finish();await back();await field('sample').waitFor();
    expect(await field('dialog').count()).toBe(0);expect(await field('host-select').inputValue()).toBe('first');
    expect((await field('page').innerText()).trim().endsWith('添加服务器')).toBe(true);
    await field('add').click();expect(await field('host').inputValue()).toBe('');
    await field('user').fill('second');await page.keyboard.press('Escape');await field('add').click();
    expect(await field('user').inputValue()).toBe('second');await field('discard').click();await field('add').click();
    expect(await field('user').inputValue()).toBe('');expect(await field('discard').count()).toBe(0);
    expect(await page.evaluate('window.calls')).toEqual({pick:1,inspect:1,connect:1,release:1});expect(errors).toEqual([]);
  }finally{await browser.close();}
},30000);
