import { describe, it, expect, vi } from 'vitest';
import { WheelIntent } from '../wheelIntent';
import { normalizeFocusedPages } from '../pageLayout';
import { installMonitorRoute, openServerStatus, openSiteSection, serverDestination, takeSiteSection } from '../monitorNavigation';

describe('public island navigation', () => {
  it('opens server and website independently with both tabs hidden', () => {
    const target=new EventTarget(),store={setMaxExpandTab:vi.fn(),setMaxExpand:vi.fn()};
    vi.stubGlobal('window',target);
    try {
      expect(normalizeFocusedPages(null).filter(p=>p.visible).map(p=>p.id)).toEqual(['notchShare']);
      installMonitorRoute(target,()=>store);
      openServerStatus();expect(takeSiteSection()).toBeNull();
      openSiteSection('requests');expect(takeSiteSection()).toBe('requests');
      openSiteSection();expect(takeSiteSection()).toBe('status');
      expect(takeSiteSection()).toBeNull();
      expect(store.setMaxExpandTab.mock.calls).toEqual([['serverStatus'],['websiteStatus'],['websiteStatus']]);
      expect(store.setMaxExpand).toHaveBeenCalledTimes(3);
    } finally {vi.unstubAllGlobals();}
  });
  it('keeps agent pairing, telemetry, site alerts and verification notices on their own destinations', () => {
    expect([undefined,'status','connect','sites','requests','history'].map(serverDestination))
      .toEqual(['requests','serverStatus','modules','status','requests','history']);
  });
  it('starts with collaboration and preserves a migrated layout', () => {
    const visible = (raw: unknown) => normalizeFocusedPages(raw).filter(row => row.visible).map(row => row.id);
    expect(visible(null)).toEqual(['notchShare']);
    expect(visible(['todo', 'aiChat', 'notchShare'].map(id => ({id, visible:true})))).toEqual(['todo','aiChat','notchShare']);
    expect(visible([{id:'unknown',visible:true},{id:'todo',visible:false},{id:'todo',visible:true}])).toEqual(['notchShare']);
  });
  it('turns a short page in one detent and a long one in two after the boundary', () => {
    const wheel = new WheelIntent();
    expect(wheel.push(120, 0, true, true)).toBe(true);
    wheel.content(300);
    expect(wheel.push(120, 400, false, true)).toBe(false);
    expect(wheel.push(120, 490, false, true)).toBe(true);
  });
  it('waits out trackpad inertia then accepts a new swipe once', () => {
    const wheel = new WheelIntent();
    wheel.content(100);
    for (let t = 116; t <= 500; t += 16) expect(wheel.push(12, t, false, false)).toBe(false);
    expect(wheel.push(20, 800, false, false)).toBe(false);
    expect(wheel.push(20, 816, false, false)).toBe(true);
    expect(wheel.push(55, 832, true, false)).toBe(false);
  });
});
