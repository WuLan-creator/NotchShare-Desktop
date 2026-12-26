'use strict';
const fs=require('fs');
const morph=require('../vendor/quick-pill/motion.cjs');
const PAGE_HEIGHTS=Object.freeze({home:244,files:380,devices:380,server:420,settings:380});
function validPage(page){return typeof page==='string'&&Object.hasOwn(PAGE_HEIGHTS,page);}
function geometry(display,anchor,expanded,page='home'){
  const b=display.bounds,work=display.workArea,a=work?.width>0&&work?.height>0?work:b;
  // Electron already returns DIP rectangles. Applying scaleFactor again would
  // make the same logical desktop behave differently at different DPI settings.
  const margin=expanded?Math.min(8,Math.floor((a.width-1)/2)):0;
  // A 1600-DIP work area has room for the desktop panel; smaller desktops use
  // the laptop preset. Both presets still shrink to fit a narrow work area.
  const width=expanded?Math.min(a.width>=1600?440:360,a.width-2*margin):Math.min(210,a.width);
  const height=expanded?Math.min(PAGE_HEIGHTS[validPage(page)?page:'home'],Math.floor(a.height*.7)):Math.min(40,a.height);
  return {x:Math.round(Math.max(a.x+margin,Math.min(a.x+a.width-width-margin,anchor.x-width/2))),y:Math.round(Math.max(a.y,Math.min(a.y+a.height-height,anchor.y))),width,height};
}
function contains(r,p){return p.x>=r.x&&p.x<r.x+r.width&&p.y>=r.y&&p.y<r.y+r.height;}
class Island{
  constructor({window,screen,file,changed,passive=false,animated=false,reducedMotion=()=>false,clock={now:()=>Date.now(),set:setTimeout,clear:clearTimeout}}){Object.assign(this,{window,screen,file,changed,animated,reducedMotion,clock});this.motion={active:false,phase:"idle",id:0};this.expanded=false;this.currentPage='home';this.holds=0;this.dragging=false;this.inside=false;this.sticky=false;let d=screen.getPrimaryDisplay();this.anchor={x:d.bounds.x+d.bounds.width/2,y:d.bounds.y};try{const p=JSON.parse(fs.readFileSync(file,'utf8'));if(Number.isFinite(p.x)&&Number.isFinite(p.y))this.anchor=p;}catch{}this.apply();this.displayEvents=['display-metrics-changed','display-added','display-removed'];this.refit=()=>{const moving=this.motion.active;this.apply();if(moving)this.changed(this.expanded);};for(const event of this.displayEvents)screen.on?.(event,this.refit);if(!passive)this.timer=setInterval(()=>this.hover(),35);}
  display(){return this.screen.getDisplayNearestPoint({x:Math.round(this.anchor.x),y:Math.round(this.anchor.y)});}
  cancelMotion(){if(this.motionTimer)this.clock.clear(this.motionTimer);this.motionTimer=null;this.motion={active:false,phase:'idle',id:this.motion.id};}
  apply(smooth=false){
    const target=geometry(this.display(),this.anchor,this.expanded,this.currentPage);this.target=target;
    const from=this.window.getBounds?.();this.cancelMotion();
    if(!smooth||!this.animated||this.reducedMotion()||this.dragging||!from||Object.keys(target).every(k=>target[k]===from[k])){this.window.setBounds(target);return false;}
    const start=this.clock.now(),id=this.motion.id+1;
    this.motion={active:true,phase:this.expanded?'opening':'closing',id};
    const tick=()=>{
      if(this.motion.id!==id||!this.motion.active)return;
      const elapsed=this.clock.now()-start;
      this.window.setBounds(morph.rectangle(from,target,morph.progress(elapsed)));
      if(elapsed>=morph.duration){this.cancelMotion();this.changed(this.expanded);}
      else this.motionTimer=this.clock.set(tick,16);
    };
    this.motionTimer=this.clock.set(tick,16);return true;
  }
  page(page){
    if(!validPage(page))return false;
    if(this.currentPage!==page){
      const old=this.target||this.window.getBounds(),cursor=this.screen.getCursorScreenPoint();
      this.currentPage=page;const next=geometry(this.display(),this.anchor,this.expanded,page);
      // A bottom-tab click must not become a synthetic mouse leave when the
      // destination is shorter. Keep its old region until genuine pointer exit
      // or entry into the new panel; no timeout or global sticky window.
      if(this.expanded&&next.height<old.height&&contains(old,cursor))this.navigationRegion=old;
      if(this.apply(this.expanded))this.changed(this.expanded);
    }return true;
  }
  set(value,sticky=false){if(this.dragging&&!value)return;this.sticky=sticky&&value;if(!value)this.currentPage='home';if(this.expanded===value)return;this.expanded=value;if(!value)this.navigationRegion=null;this.apply(true);this.changed(value);}
  hold(value){this.holds=Math.max(0,this.holds+(value?1:-1));if(!value)this.leaveAt=this.clock.now();}
  hover(){
    if(this.dragging){const p=this.screen.getCursorScreenPoint();this.anchor={x:this.dragAnchor.x+p.x-this.dragCursor.x,y:this.dragAnchor.y+p.y-this.dragCursor.y};this.apply();return;}
    const p=this.screen.getCursorScreenPoint(),r=this.target||this.window.getBounds();
    const direct=contains(r,p);
    if(this.navigationRegion&&(direct||!contains(this.navigationRegion,p)))this.navigationRegion=null;
    const inside=direct||!!this.navigationRegion&&contains(this.navigationRegion,p);
    if(inside){this.leaveAt=0;this.sticky=false;if(!this.inside)this.enterAt=this.clock.now();if(!this.expanded&&this.clock.now()-this.enterAt>=45)this.set(true);}
    else {if(this.inside||!this.leaveAt)this.leaveAt=this.clock.now();if(this.expanded&&!this.holds&&!this.sticky&&this.clock.now()-this.leaveAt>=220)this.set(false);}
    this.inside=inside;
  }
  drag(start){
    if(start){if(this.motion.active){this.cancelMotion();this.window.setBounds(this.target);this.changed(this.expanded);}this.navigationRegion=null;this.dragging=true;this.dragCursor=this.screen.getCursorScreenPoint();const b=this.window.getBounds();this.anchor={x:b.x+b.width/2,y:b.y};this.dragAnchor={...this.anchor};}
    else if(this.dragging){this.dragging=false;const b=this.window.getBounds();this.anchor={x:b.x+b.width/2,y:b.y};fs.writeFileSync(this.file,JSON.stringify(this.anchor),{mode:0o600});this.leaveAt=this.clock.now();}
  }
  close(){this.cancelMotion();clearInterval(this.timer);for(const event of this.displayEvents)this.screen.removeListener?.(event,this.refit);}
}
module.exports={Island,geometry};
