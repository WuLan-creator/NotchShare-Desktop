'use strict'
;(() => {
  const width = 166, height = 90, middle = 83, eyeY = 50
  let serial = 0

  // Each SVG has independent paint servers. The two comparison panes coexist.
  function kitten(id) {
    // Keep the original eye centers and hit area for the crossed pose.
    const eye = (side, x) => `
      <g transform="translate(${x} 50)">
        <g transform="scale(${side==='left'?1:-1} 1)">
          <path d="M-15-9 Q-10-7-6-8 Q4-11 12-3 Q11 10 1 11 Q-11 11-13-4Z" fill="#091325" stroke="#081322" stroke-width="1.7" stroke-linejoin="round"/>
          <path class="cat-eye-${side}" d="M-12-6 Q0-11 11-2 Q9 9 0 9 Q-10 10-12-6Z" fill="#f6f8ef"/>
        </g>
        <g class="cat-normal" clip-path="url(#${id}eye-${side})">
          <g class="cat-pupil cat-pupil-${side}">
            <circle r="9.2" fill="url(#${id}iris-${side})" stroke="#112035" stroke-width="1.2"/>
            <path d="M0-8 Q9.8-2 0 7 Q-9.8-2 0-8" fill="#071429"/>
            <path d="M-5 5Q-1 9 4 6" stroke="#fff" opacity=".65" stroke-width="1.2" fill="none"/>
            <circle cx="-2.7" cy="-3.2" r="2.1" fill="white"/>
            <circle cx="3.1" cy="2.2" r=".95" fill="white"/>
          </g>
        </g>
        <path class="cat-dizzy" d="M0 0c0-3 4-2.9 4 .1 0 5.8-10 5.2-10-.5 0-9.7 15-9.2 15 1.3 0 4.3-4 8-8 8"
          fill="none" stroke="#4e302f" stroke-width="2.25" stroke-linecap="round"/>
      </g>`
    const paw = (x, dir) => `
      <g transform="translate(${x} 79) scale(${dir} 1)">
        <g class="cat-paw">
          <ellipse cx=".4" cy="6" rx="17" ry="5" fill="url(#${id}shadow)"/>
          <path d="M-14 1C-14-7-8-13 1-13 10-13 15-6 14 2 13.6 6 11 8 7.5 7.6Q5 7.5 4 6C2.4 9.8-4.1 9.2-5.6 6.1-9.4 8.8-14 6-14 1Z"
            fill="url(#${id}fur)" stroke="var(--cat-edge)" stroke-width="1.55"/>
          <path d="M-11.2-4.1Q-7.3-12 2.2-11.2" fill="none" stroke="#fffdfa" stroke-width="1.65" stroke-linecap="round"/>
          <path d="M-5.5 6.2Q-7 3.5-6 .4M4.1 6.2Q5.7 3.1 4.8-.2" fill="none" stroke="#66819b" stroke-width="1.3" stroke-linecap="round"/>
        </g>
      </g>`
    return `<svg class="studio-cat" aria-hidden="true" focusable="false" data-state="idle" viewBox="0 0 166 90" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="${id}fur" cx=".48" cy=".25" r=".8">
          <stop stop-color="#f6feff"/><stop offset=".65" stop-color="#e1f3ff"/><stop offset="1" stop-color="var(--cat-shade)"/>
        </radialGradient>
        <linearGradient id="${id}coat" x1="0" y1="0" x2=".36" y2="1">
          <stop stop-color="#627e9d"/><stop offset=".5" stop-color="#2b4669"/><stop offset="1" stop-color="#101d38"/>
        </linearGradient>
        <linearGradient id="${id}iris-left" x2="0" y2="1">
          <stop stop-color="#006987"/><stop offset=".55" stop-color="#12c8c7"/><stop offset="1" stop-color="#b4fff1"/>
        </linearGradient>
        <linearGradient id="${id}iris-right" x2="0" y2="1">
          <stop stop-color="#ab5017"/><stop offset=".6" stop-color="#ff9e29"/><stop offset="1" stop-color="#ffeb86"/>
        </linearGradient>
        <radialGradient id="${id}shadow">
          <stop stop-color="#472425" stop-opacity=".38"/><stop offset="1" stop-color="#372421" stop-opacity="0"/>
        </radialGradient>
        <path id="${id}head" d="M43 41Q37 21 43 8Q45 5 63 25Q72 21 80 22L78 17 88 21 92 18 93 23 102 25Q121 5 123 8Q129 21 123 41Q128 47 128 55L134 56 128 62 132 65Q117 78 83 81Q49 78 34 65L38 62 32 56 38 55Q38 47 43 41Z"/>
        <clipPath id="${id}mask"><use href="#${id}head"/></clipPath>
        <clipPath id="${id}eye-left"><path d="M-12-6 Q0-11 11-2 Q9 9 0 9 Q-10 10-12-6Z"/></clipPath>
        <clipPath id="${id}eye-right"><path transform="scale(-1 1)" d="M-12-6 Q0-11 11-2 Q9 9 0 9 Q-10 10-12-6Z"/></clipPath>
        <clipPath id="${id}ledge"><rect width="166" height="79"/></clipPath>
      </defs>
      <g clip-path="url(#${id}ledge)">
        <g class="cat-tumble">
          <path d="M17 80Q29 59 57 67H109Q137 59 149 80Z" fill="url(#${id}coat)" stroke="var(--cat-edge)" stroke-width="1.6"/>
          <use href="#${id}head" fill="url(#${id}coat)"/>
          <g clip-path="url(#${id}mask)">
            ${[false,true].map(flip=>`<g transform="${flip?'translate(166,0) scale(-1,1)':''}">
              <path d="M43 12Q39 24 46 42L60 28Z" fill="#0d2038"/>
              <path d="M45 16Q44 27 48 36L56 29Z" fill="#de919f"/>
              <path d="M43 39L47 32 48 36 53 34 48 40Z" fill="#eef4fa"/>
              <path d="M41 46Q52 32 66 34L68 37Q56 35 41 46Z" fill="#a4c6d7"/>
              <path d="M36 48L51 54 34 52M36 56L48 59 37 61" fill="#6bacc3"/>
              <path d="M67 23L76 33 73 21Z" fill="#263852"/>
            </g>`).join('')}
            <path d="M37 69Q47 65 57 66L52 62Q65 66 75 59L83 49 91 59Q101 66 114 62L109 66Q119 65 129 69L108 82H58Z" fill="url(#${id}fur)"/>
            <path d="M83 26L85 32 91 34 85 36 83 42 81 36 75 34 81 32Z" fill="#92fff0"/>
            <circle cx="83" cy="34" r="2" fill="#fff"/>
          </g>
          <use href="#${id}head" fill="none" stroke="var(--cat-edge)" stroke-width="1.6" stroke-linejoin="round"/>
          <path d="M42 36Q39 22 44 10L60 25M106 25 122 10Q127 23 124 36" fill="none" stroke="var(--cat-rim)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M49 58 29 54M47 62 27 63M49 66 34 72M117 58 137 54M119 62 139 63M117 66 132 72"
            fill="none" stroke="var(--cat-whiskers)" stroke-width="1.25" stroke-linecap="round"/>
          ${eye('left',66.5)}
          ${eye('right',99.5)}
          <path class="cat-worry" d="M70 33Q74 34 77 30M96 33Q92 34 89 30" fill="none" stroke="#e8fffe" stroke-linecap="round" stroke-width="1.8"/>
          <ellipse cx="83" cy="65" rx="12" ry="7.5" fill="#effaff"/>
          <path d="M79.5 59Q83 57.2 86.5 59Q87.4 60 83 62.8Q78.6 60 79.5 59Z" fill="#ca677b" stroke="#753e38" stroke-width="1.1"/>
          <path class="cat-smile" d="M83 63Q83 67.5 78.8 67Q76.4 67 75.7 65M83 63Q83 67.5 87.2 67Q89.6 67 90.3 65"
            stroke="#233d52" stroke-width="1.6" stroke-linecap="round" fill="none"/>
          <ellipse class="cat-gasp" cx="83" cy="68" rx="3.2" ry="3.5" fill="#ae5852" stroke="#233d52" stroke-width="1.35"/>
        </g>
      </g>
      <g class="cat-stars" fill="#ffdb6b" stroke="#945331" stroke-width=".7" stroke-linejoin="round">
        <path d="m51 19 2 5 5 1-4 3 1 5-4-2-5 2 2-5-4-3 5-1Z"/>
        <path d="m101 30 2 7 6 2-6 2-2 7-2-7-6-2 6-2Z"/>
        <path d="m70 13 1 4 4 1-4 1-1 4-1-4-4-1 4-1Z"/>
      </g>
      ${paw(27,1)}
      ${paw(139,-1)}
      <rect class="cat-bridge" x="76" y="42" width="14" height="16" fill="none"/>
    </svg>`
  }

  function mount(view) {
    const hero = view.querySelector('.hero')
    hero.insertAdjacentHTML('beforeend', kitten('kitten'+(++serial)+'-'))
    const cat = hero.querySelector('.studio-cat')
    const pupils = [...cat.querySelectorAll('.cat-pupil')]
    let waiting, recovering, frame, px, py, latched = false

    function look(x, y, cross = false) {
      const distance = Math.max(58,Math.hypot(x,y))
      pupils.forEach((eye,i) => {
        const dx = cross ? (i ? -5 : 5) : x*3.4/distance
        const dy = cross ? .3 : y*3/distance
        const offset = 'translate('+dx.toFixed(1)+' '+dy.toFixed(1)+')'
        if (eye.getAttribute('transform') !== offset) eye.setAttribute('transform',offset)
      })
    }

    function reset() {
      cancelAnimationFrame(frame)
      clearTimeout(waiting)
      clearTimeout(recovering)
      frame = waiting = recovering = null
      latched = false
      cat.dataset.state = 'idle'
      look(0,0)
    }
    function track() {
      frame = null
      if (view.classList.contains('small')) return
      const r = cat.getBoundingClientRect()
      if (!r.width || !r.height) return
      const x = (px-r.left)*width/r.width - middle, y = (py-r.top)*height/r.height - eyeY
      const bridge = Math.abs(x) <= 7 && Math.abs(y) <= 8
      if (bridge && !latched) {
        if (waiting) return
        cat.dataset.state = 'crossed'
        look(0,0,true)
        waiting = setTimeout(() => {
          waiting = null
          cat.dataset.state = 'faint'
          recovering = setTimeout(() => {
            recovering = null
            latched = true
            cat.dataset.state = 'idle'
            look(0,0)
            track()
          },1650)
        },1000)
        return
      }
      if (bridge) return
      latched = false
      clearTimeout(waiting)
      waiting = null
      if (cat.dataset.state !== 'tracking') cat.dataset.state = 'tracking'
      look(x,y)
    }
    view.addEventListener('pointermove',e => {
      if (e.pointerType === 'touch' || e.buttons || view.classList.contains('small')) return
      px = e.clientX
      py = e.clientY
      if (!recovering && !frame) frame = requestAnimationFrame(track)
    }, {passive:true})
    view.addEventListener('pointerleave',reset)
    view.addEventListener('pointercancel',reset)
    window.addEventListener('blur',reset)
    reset()
    return { reset }
  }
  window.StudioCat = { mount }
})()
