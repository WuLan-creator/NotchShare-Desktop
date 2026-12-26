/* eIsland · GPL-3.0-or-later. */
import {build} from 'esbuild';
import {chromium,type Locator} from 'playwright';
import {expect,it,vi} from 'vitest';

function luminance(css:string){
  const [r,g,b]=(css.match(/\d+/g)||[]).map(n=>Number(n)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
  return 0.2126*r+0.7152*g+0.0722*b;
}
function contrast(a:string,b:string){
  const x=luminance(a),y=luminance(b);
  return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
}
const style=(b:Locator)=>b.evaluate(el=>{
  const s=getComputedStyle(el);
  return {bg:s.backgroundColor,fg:s.color,border:s.borderTopStyle,width:s.borderTopWidth,edge:s.borderTopColor,
    outline:s.outlineStyle,ring:s.outlineWidth,cursor:s.cursor,disabled:el.matches(':disabled'),
    transitioning:el.getAnimations().some(a=>a instanceof CSSTransition&&(a.pending||a.playState==='running'))};
});

it.runIf(process.env.NOTCH_QA_WEBSITE_IMPORT==='1')('keeps import compact and shows translated, visibly distinct confirmation controls',async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.NOTCH_QA_BROWSER||undefined});
  try{
    const page=await browser.newPage({viewport:{width:665,height:400}});
    const bundle=await build({bundle:true,write:false,outfile:'fixture.js',platform:'browser',jsx:'automatic',
      stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
        import {createRoot} from 'react-dom/client';import i18n from 'i18next';import {initReactI18next} from 'react-i18next';
        import zh from './i18n/zh-CN.json';import tw from './i18n/zh-TW.json';import en from './i18n/en-US.json';import ja from './i18n/ja-JP.json';
        import {WebsiteImport} from './src/renderer/components/focused/WebsiteImport';
        import './src/renderer/components/states/maxExpand/components/notchShare/notchShare.css';
        import './src/renderer/components/focused/wisland.css';import './src/renderer/components/focused/websiteStatus.css';
        window.notchCandidate={websiteChoose:async()=>({id:'feed-qa',name:'QA',endpoint:'https://example.invalid/test/',manual:false}),
          websiteConnect:()=>new Promise(r=>window.finish=()=>r(true))};
        window.language=lang=>i18n.changeLanguage(lang);
        i18n.use(initReactI18next).init({lng:'zh-CN',fallbackLng:false,resources:Object.fromEntries(
          Object.entries({'zh-CN':zh,'zh-TW':tw,'en-US':en,'ja-JP':ja}).map(([k,v])=>[k,{translation:v}]))})
          .then(()=>createRoot(document.getElementById('root')).render(<WebsiteImport/>));
      `}});
    await page.setContent('<style>body{background:#433d56}button{appearance:none;background:none;border:0}</style><section id="root" class="wi-site-status notchshare-native"></section>');
    await page.addStyleTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.text});
    await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
    const button=(id:string)=>page.locator('[data-website-'+id+']');
    const open=button('import'),ok=button('connect'),cancel=button('cancel');
    await open.waitFor();
    for(const width of [360,665]){
      await page.setViewportSize({width,height:400});
      const area=page.locator('.wi-website-import');
      expect(await area.innerText()).toBe('导入网站 JSON');
      expect((await area.boundingBox())!.height).toBeLessThanOrEqual(32);
    }
    const initial=await style(open);
    expect(initial.border).toBe('solid');expect(initial.width).toBe('1px');expect(contrast(initial.bg,initial.edge)).toBeGreaterThan(3);
    await page.keyboard.press('Tab');expect((await style(open)).ring).toBe('2px');
    await page.keyboard.press('Enter');await ok.waitFor();
    for(const [lang,label] of [['zh-CN','取消'],['zh-TW','取消'],['en-US','Cancel'],['ja-JP','キャンセル']]){
      await page.evaluate('window.language('+JSON.stringify(lang)+')');
      await cancel.filter({hasText:label}).waitFor();expect(await cancel.innerText()).toBe(label);
    }
    const yes=await style(ok),no=await style(cancel);expect(yes.bg).not.toBe(no.bg);
    for(const s of [initial,yes,no]){expect(s.border).toBe('solid');expect(contrast(s.bg,s.fg)).toBeGreaterThanOrEqual(4.5);}
    for(const b of [ok,cancel]){await b.focus();expect(await style(b)).toMatchObject({outline:'solid',ring:'2px'});}
    await cancel.click();await ok.waitFor({state:'detached'});await open.click();await ok.click();
    await vi.waitFor(async()=>{
      for(const b of [open,ok,cancel]){
        expect(await style(b)).toMatchObject({disabled:true,transitioning:false,border:'dashed',cursor:'not-allowed'});
      }
    },{timeout:5000,interval:50});
    await page.evaluate('window.finish()');await ok.waitFor({state:'detached'});
    expect(await open.isEnabled()).toBe(true);
  }finally{await browser.close();}
},30000);
