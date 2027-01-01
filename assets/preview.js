// Интерактивное превью: игрок бежит за курсором, клик — прыжок, клик по манекену — удар.
(() => {
  'use strict';
  const canvas = document.getElementById('preview-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = 960;
  const H = 440;
  const GROUND = 340;
  const on = { circles: true, particles: true, trail: true };
  const player = { x: 260, y: 0, vy: 0, target: 260, step: 0, face: 1 };
  const dummy = { x: 690, shake: 0 };
  const circles = [];
  const particles = [];
  const trail = [];
  let colors;
  let zoom = 1;
  let zoomNow = 1;
  let visible = false;
  let frame = 0;
  let last = 0;

  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.clientWidth * ratio;
    canvas.height = canvas.clientWidth * (H / W) * ratio;
  }
  function readTheme() {
    colors = document.documentElement.dataset.theme === 'red'
      ? ['255, 30, 66', '255, 120, 140'] : ['168, 85, 247', '0, 240, 255'];
  }

  function jump() {
    if (player.y > 0) return;
    player.vy = 620;
    if (on.circles) circles.push({ x: player.x, age: 0 });
  }
  function hit() {
    dummy.shake = 1;
    player.face = dummy.x > player.x ? 1 : -1;
    if (!on.particles) return;
    for (let i = 0; i < 22; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 90 + Math.random() * 230;
      particles.push({ x: dummy.x, y: GROUND - 90, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 90, age: 0, size: 5 + Math.random() * 7, color: i % 2 });
    }
  }

  // Экранные координаты с учётом зума вокруг игрока.
  function toWorld(event) {
    const box = canvas.getBoundingClientRect();
    const sx = ((event.clientX - box.left) / box.width) * W;
    const sy = ((event.clientY - box.top) / box.height) * H;
    return { x: player.x + (sx - player.x) / zoomNow, y: GROUND - 60 + (sy - (GROUND - 60)) / zoomNow };
  }
  canvas.addEventListener('pointermove', event => {
    player.target = Math.max(60, Math.min(W - 60, toWorld(event).x));
  });
  canvas.addEventListener('pointerdown', event => {
    const point = toWorld(event);
    if (Math.abs(point.x - dummy.x) < 50 && point.y > GROUND - 160) hit(); else jump();
  });
  canvas.addEventListener('keydown', event => {
    if (event.code === 'Space') { event.preventDefault(); jump(); }
    if (event.code === 'Enter') hit();
    if (event.code === 'ArrowLeft') player.target = Math.max(60, player.target - 60);
    if (event.code === 'ArrowRight') player.target = Math.min(W - 60, player.target + 60);
  });
  document.querySelectorAll('[data-preview]').forEach(input => {
    input.addEventListener('change', () => { on[input.dataset.preview] = input.checked; });
  });
  document.getElementById('preview-zoom').addEventListener('input', event => { zoom = Number(event.target.value); });
  document.getElementById('preview-jump').addEventListener('click', jump);
  document.getElementById('preview-hit').addEventListener('click', hit);

  function update(dt) {
    const dx = player.target - player.x;
    const move = Math.sign(dx) * Math.min(Math.abs(dx), 330 * dt);
    player.x += move;
    if (Math.abs(move) > 0.5) { player.face = Math.sign(move); player.step += dt * 12; }
    player.vy -= 1700 * dt;
    player.y = Math.max(0, player.y + player.vy * dt);
    if (player.y === 0) player.vy = 0;
    zoomNow += (zoom - zoomNow) * Math.min(1, dt * 7);
    dummy.shake = Math.max(0, dummy.shake - dt * 3);
    trail.push({ x: player.x, y: player.y, age: 0 });
    for (const list of [circles, particles, trail]) {
      for (const item of list) item.age += dt;
    }
    for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt; }
    while (circles[0]?.age > 1.1) circles.shift();
    while (particles[0]?.age > 0.95) particles.shift();
    while (trail[0]?.age > 0.55) trail.shift();
  }

  function figure(x, lift, skin, shirt, pants, swing, face) {
    const base = GROUND - lift;
    const limb = (px, top, length, angle, color) => {
      ctx.save(); ctx.translate(px, top); ctx.rotate(angle); ctx.fillStyle = color; ctx.fillRect(-7, 0, 14, length); ctx.restore();
    };
    limb(x - 2, base - 50, 50, swing, pants);
    limb(x - 2, base - 98, 46, -swing, shirt);
    ctx.fillStyle = shirt; ctx.fillRect(x - 13, base - 100, 26, 52);
    limb(x + 2, base - 50, 50, -swing, pants);
    ctx.fillStyle = skin; ctx.fillRect(x - 17, base - 136, 34, 34);
    ctx.fillStyle = '#1b1526'; ctx.fillRect(x - 17, base - 136, 34, 10); ctx.fillRect(x + face * 9 - 3, base - 121, 6, 6);
    limb(x + 2, base - 98, 46, swing, skin);
  }

  function draw() {
    const scale = canvas.width / W;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(player.x, GROUND - 60);
    ctx.scale(zoomNow, zoomNow);
    ctx.translate(-player.x, -(GROUND - 60));

    ctx.strokeStyle = `rgba(${colors[0]}, 0.22)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) { const y = GROUND - 40 + i * i * 4; ctx.moveTo(-400, y); ctx.lineTo(W + 400, y); }
    for (let i = -16; i <= 16; i++) { ctx.moveTo(W / 2 + i * 60, GROUND - 40); ctx.lineTo(W / 2 + i * 110, H); }
    ctx.stroke();

    for (const circle of circles) {
      const t = circle.age / 1.1;
      const radius = 20 + 120 * (1 - (1 - t) ** 3);
      [[radius, 6, 0], [radius * 0.72, 3, 1]].forEach(([r, width, color]) => {
        ctx.beginPath();
        ctx.ellipse(circle.x, GROUND, r, r * 0.3, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${colors[color]}, ${1 - t})`;
        ctx.lineWidth = width;
        ctx.stroke();
      });
    }

    if (on.trail && trail.length > 2) {
      for (let i = 1; i < trail.length; i++) {
        const a = trail[i - 1];
        const b = trail[i];
        const alpha = (1 - b.age / 0.55) * 0.6;
        if (alpha <= 0) continue;
        ctx.fillStyle = `rgba(${colors[i % 12 < 6 ? 0 : 1]}, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(a.x, GROUND - a.y - 10); ctx.lineTo(b.x, GROUND - b.y - 10);
        ctx.lineTo(b.x, GROUND - b.y - 120); ctx.lineTo(a.x, GROUND - a.y - 120);
        ctx.fill();
      }
    }

    figure(dummy.x + Math.sin(dummy.shake * 30) * dummy.shake * 9, 0, dummy.shake > 0.4 ? '#ff8d8d' : '#c9a37c', dummy.shake > 0.4 ? '#c64a4a' : '#6b5137', '#4a3826', 0, -1);
    const running = Math.abs(player.target - player.x) > 2;
    figure(player.x, player.y, '#e0b28c', `rgb(${colors[0]})`, '#2b2f4a', player.y > 0 ? 0.5 : running ? Math.sin(player.step) * 0.6 : 0, player.face);

    for (const p of particles) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.age * 6);
      ctx.fillStyle = `rgba(${colors[p.color]}, ${Math.max(0, 1 - p.age / 0.95)})`;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? p.size * 0.45 : p.size;
        ctx.lineTo(Math.cos((i * Math.PI) / 5) * r, Math.sin((i * Math.PI) / 5) * r);
      }
      ctx.fill();
      ctx.restore();
    }
  }

  function loop(now) {
    update(Math.min(0.04, (now - last) / 1000));
    last = now;
    draw();
    frame = visible ? requestAnimationFrame(loop) : 0;
  }

  readTheme();
  resize();
  document.addEventListener('zxc-theme', readTheme);
  window.addEventListener('resize', resize);
  // Анимация работает, только пока превью видно на экране.
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible && !frame) { last = performance.now(); frame = requestAnimationFrame(loop); }
  }).observe(canvas);
})();
