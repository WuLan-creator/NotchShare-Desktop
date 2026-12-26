// Original, static SVG scenery. Generate once per palette, no animation loop.
window.StudioArt = (() => {
  const scenes = {}
  function landscape(dawn) {
    let seed = dawn ? 739 : 391
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const id = dawn ? 'd' : 'n'
    const body = dawn ? '#fffaf3' : '#101921'
    const sky = dawn ? ['#ffdfbf','#ffc491','#fff0d4'] : ['#0c2340','#345e80','#90cdc6']
    const hills = dawn ? ['#f59c73','#c17e69','#9c645c','#753f40'] : ['#437993','#2e5874','#1b3b56','#0c2234']
    const stops = (colors) => colors.map((c,i) => '<stop offset="'+i/(colors.length-1)+'" stop-color="'+c+'"/>').join('')
    function ridge(points, rough) {
      const d = ['M0 115']
      for (let i=1; i<points.length; i++) {
        const [x1,y1] = points[i-1], [x2,y2] = points[i]
        for(let x=x1; x<x2; x+=1.25) {
          const y = y1 + (x-x1)/(x2-x1)*(y2-y1) + (rand()-.5)*rough
          d.push('L'+x+' '+y.toFixed(1))
        }
      }
      return d.join('')+'L410 115Z'
    }
    const range = [
      [[0,49],[147,55],[175,36],[185,43],[205,29],[216,37],[221,35],[245,49],[262,44],[279,47],[304,35],[313,37],[331,21],[344,36],[356,31],[385,49],[410,42]],
      [[0,56],[118,49],[154,35],[186,54],[201,47],[213,51],[226,46],[258,58],[288,53],[310,47],[332,51],[379,23],[410,32]],
      [[0,57],[140,50],[153,59],[173,54],[211,65],[253,72],[274,72],[309,62],[324,60],[345,49],[356,51],[399,29],[410,28]],
      [[0,66],[170,66],[206,78],[243,83],[291,86],[332,72],[359,66],[385,53],[410,41]]
    ]
    let stars = '', glints = '', forest = '', birds = ''
    if (!dawn) {
      for (let i=0;i<86;i++) {
        const x = Math.floor(rand()*400)
        stars += '<circle cx="'+x+'" cy="'+Math.floor(rand()*46)+'" r="'+(rand()*.66+.14).toFixed(2)+'" fill="white" opacity="'+(rand()*.8+.18).toFixed(2)+'"/>'
      }
      for(const [x,y] of [[208,20],[311,12],[252,31]]) stars += '<path d="M'+x+' '+y+'l.55 2.3 2.2.55-2.2.55-.55 2.3-.55-2.3-2.2-.55 2.2-.55Z" fill="#fff7e6"/>'
    } else {
      for(const [x,y,s] of [[232,21,1.2],[246,15,.77],[254,19,.49],[221,28,.57]]) birds += '<path transform="translate('+x+' '+y+') scale('+s+')" d="M-5 -2Q-1 -2 0 1Q1 -2 5 -2Q2 -1 0 2Q-2 -1 -5 -2" fill="#84442b"/>'
    }
    for (let i=0;i<70;i++) {
      const x = 285 + (rand()-.5)*(i<40 ? 32 : 150), y = rand()*15 + 65
      glints += '<path d="M'+x.toFixed(1)+' '+y.toFixed(1)+'h'+(rand()*13).toFixed(1)+'" stroke="#fff7dc" stroke-width=".65" opacity="'+(rand()*.8+.1).toFixed(2)+'"/>'
    }
    for(let i=0;i<80;i++) {
      const x = 318+rand()*92, h = (x-300)*(.06+rand()*.25), y = 84-(x-318)*.34
      forest += '<use href="#'+id+'pine" transform="translate('+x.toFixed(1)+' '+y.toFixed(1)+') scale('+(h/24).toFixed(2)+')"/>'
    }
    const layer = (n) => '<path d="'+ridge(range[n],n===3?1.2:2.25)+'" fill="'+hills[n]+'"/>'
    return '<svg aria-hidden="true" class="scenery" viewBox="0 0 408 112" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">'+
      '<defs><linearGradient id="'+id+'sky" x2="0" y2="1">'+stops(sky)+'</linearGradient>'+
      '<linearGradient id="'+id+'fade" x2="0" y2="1"><stop offset=".44" stop-color="'+body+'" stop-opacity="0"/><stop offset="1" stop-color="'+body+'"/></linearGradient>'+
      '<linearGradient id="'+id+'veil"><stop stop-color="'+body+'" offset="0"/><stop stop-color="'+body+'" offset=".23" stop-opacity=".94"/><stop stop-color="'+body+'" offset=".6" stop-opacity="0"/></linearGradient>'+
      '<radialGradient id="'+id+'halo"><stop stop-color="'+(dawn?'#fffab2':'#c4fcff')+'" stop-opacity=".88"/><stop offset="1" stop-color="'+(dawn?'#ffdf92':'#8ff8ff')+'" stop-opacity="0"/></radialGradient>'+
      '<path id="'+id+'pine" fill="'+hills[3]+'" d="M0-24L-2-15L-1-16L-4-10L-2-11L-5-5L-3-6L-6 0H6L3-6L5-5L2-11L4-10L1-16L2-15Z"/></defs>'+
      '<rect width="408" height="112" fill="url(#'+id+'sky)"/>'+stars+
      '<circle cx="290" cy="29" r="'+(dawn?72:42)+'" fill="url(#'+id+'halo)"/>'+
      (dawn ? '<circle cx="290" cy="32" r="15.5" fill="#fffde6"/>' : '<path d="M292 14a13 13 0 1 0 10 19A14 14 0 0 1 282 14" fill="#fff7cf"/>')+birds+
      layer(0)+layer(1)+'<path d="M0 61H408V98H0Z" fill="'+sky[2]+'"/>'+glints+layer(2)+layer(3)+forest+
      '<rect width="408" height="112" fill="url(#'+id+'veil)"/><rect width="408" height="112" fill="url(#'+id+'fade)"/></svg>'
  }
  return {scene(name) {
    if (!scenes[name]) scenes[name] = landscape(name === 'dawn')
    return scenes[name]
  }}
})()
