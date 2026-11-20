'use strict';
// またたび 発表資料の操作：スライド送り、段階表示、発表者用の時計、画面に合わせた拡大・縮小
(function () {
  const STAGE_WIDTH = 1920;
  const STAGE_HEIGHT = 1080;
  /** 発表の制限時間（秒）。チーム紹介 1 分 ＋ プレゼン・デモ 8 分 */
  const LIMIT_SECONDS = 9 * 60;
  /** 場面ごとの名前と、その場面を終えたい時刻（開始からの秒）。スライドの data-scene がこの並びの番号 */
  const SCENES = [
    { name: 'チーム紹介', endAt: 60 },
    { name: '課題とコンセプト', endAt: 100 },
    { name: 'デモ', endAt: 250 },
    { name: 'AI の活用', endAt: 340 },
    { name: '技術のポイント', endAt: 410 },
    { name: 'セキュリティ', endAt: 470 },
    { name: '振り返りと締め', endAt: 520 },
  ];
  const TICK_MS = 250;
  /** 数字を数え上げる時間 */
  const COUNT_UP_MS = 1100;
  /** テストの点：色が変わり始めるまでの時間と、1 つごとの間隔（72 件で約 4 秒） */
  const DOT_START_MS = 500;
  const DOT_STEP_MS = 48;

  const stage = document.getElementById('stage');
  const slides = Array.from(stage.querySelectorAll('.slide'));
  const fragments = slides.map((s) => Array.from(s.querySelectorAll('.frag')));
  /** スライドごとの、表示済みの段階の数 */
  const shownCount = slides.map(() => 0);
  const hudTime = document.getElementById('hud-time');
  const hudScene = document.getElementById('hud-scene');
  const hudTarget = document.getElementById('hud-target');
  const progressBar = document.getElementById('progress-bar');
  const page = document.getElementById('page');
  /** 「育つスタンプ」の段階（置いていない資料では空） */
  const growthStages = Array.from(document.querySelectorAll('#growth li'));

  let current = 0;
  const timer = { running: false, startedAt: 0, carried: 0 };

  // ---------- 表示 ----------

  function fitStage() {
    const scale = Math.min(window.innerWidth / STAGE_WIDTH, window.innerHeight / STAGE_HEIGHT);
    stage.style.transform = `scale(${scale})`;
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function sceneOf(index) {
    return SCENES[Number(slides[index].dataset.scene)] || SCENES[0];
  }

  function renderFragments(index) {
    const list = fragments[index];
    list.forEach((el, i) => {
      el.classList.toggle('shown', i < shownCount[index]);
      el.classList.toggle('current', i === shownCount[index] - 1);
    });
  }

  /** 場面に合わせた演出の目印を付ける（空の色や「育つスタンプ」は、これを見てスタイル側で変える） */
  function renderScene(index) {
    const sceneNo = Number(slides[index].dataset.scene) || 0;
    document.body.dataset.scene = String(sceneNo);
    // スライドの配置の種類（hero：表紙、finale：締め、wide：横長の画面。指定なしは通常）
    document.body.dataset.layout = slides[index].dataset.layout || '';
    // 最初の場面は種のまま、最後の場面ですべて育つ
    const grown = Math.round((sceneNo / (SCENES.length - 1)) * growthStages.length);
    growthStages.forEach((el, i) => {
      el.classList.toggle('lit', i < grown);
      el.classList.toggle('now', i === grown - 1);
    });
  }

  /** data-count の数字を、0 から数え上げて見せる。動きが止まる環境でも、最後は必ず正しい数字にする */
  function countUp(el) {
    const target = Number(el.dataset.count);
    const startedAt = performance.now();
    const show = (n) => { el.textContent = Math.round(n).toLocaleString('ja-JP'); };
    const step = (now) => {
      const t = Math.min(1, (now - startedAt) / COUNT_UP_MS);
      show(target * (1 - (1 - t) ** 3));
      if (t < 1 && el.closest('.slide').classList.contains('active')) requestAnimationFrame(step);
      else show(target);
    };
    requestAnimationFrame(step);
    setTimeout(() => show(target), COUNT_UP_MS + 200);
  }

  /** data-dots の数だけ点を並べ、順に色が変わるようにずらす（テスト 1 件を 1 つの点で表す） */
  function buildDots(box) {
    for (let i = 0; i < Number(box.dataset.dots); i++) {
      const dot = document.createElement('span');
      dot.style.animationDelay = `${DOT_START_MS + i * DOT_STEP_MS}ms`;
      box.appendChild(dot);
    }
  }

  function render() {
    const changed = !slides[current].classList.contains('active');
    slides.forEach((s, i) => s.classList.toggle('active', i === current));
    if (changed) slides[current].querySelectorAll('[data-count]').forEach(countUp);
    renderFragments(current);
    renderScene(current);
    const scene = sceneOf(current);
    hudScene.textContent = scene.name;
    hudTarget.textContent = `${formatTime(scene.endAt)} までに次へ`;
    progressBar.style.width = `${((current + 1) / slides.length) * 100}%`;
    page.textContent = `${current + 1} / ${slides.length}`;
    if (location.hash !== `#${current + 1}`) history.replaceState(null, '', `#${current + 1}`);
    renderClock();
  }

  // ---------- スライド送り ----------

  function next() {
    startTimerIfIdle();
    if (shownCount[current] < fragments[current].length) {
      shownCount[current] += 1;
    } else if (current < slides.length - 1) {
      current += 1;
    }
    render();
  }

  function previous() {
    if (shownCount[current] > 0) {
      shownCount[current] -= 1;
    } else if (current > 0) {
      current -= 1;
      shownCount[current] = fragments[current].length;
    }
    render();
  }

  function goTo(index) {
    current = Math.min(slides.length - 1, Math.max(0, index));
    render();
  }

  // ---------- 発表者用の時計 ----------

  function elapsedSeconds() {
    const live = timer.running ? (Date.now() - timer.startedAt) / 1000 : 0;
    return timer.carried + live;
  }

  function renderClock() {
    const elapsed = elapsedSeconds();
    hudTime.textContent = `${formatTime(elapsed)} / ${formatTime(LIMIT_SECONDS)}`;
    document.body.classList.toggle('late', elapsed > sceneOf(current).endAt && elapsed <= LIMIT_SECONDS);
    document.body.classList.toggle('over', elapsed > LIMIT_SECONDS);
    document.body.classList.toggle('timer-on', timer.running || timer.carried > 0);
  }

  function toggleTimer() {
    if (timer.running) {
      timer.carried = elapsedSeconds();
      timer.running = false;
    } else {
      timer.startedAt = Date.now();
      timer.running = true;
    }
    renderClock();
  }

  /** 開始を押し忘れても、最初に次へ進んだときに計り始める */
  function startTimerIfIdle() {
    if (!timer.running && timer.carried === 0) toggleTimer();
  }

  function resetTimer() {
    timer.running = false;
    timer.carried = 0;
    renderClock();
  }

  // ---------- キー操作 ----------

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => { /* 全画面にできない環境ではそのまま続ける */ });
  }

  function isTyping(target) {
    return Boolean(target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]'));
  }

  /** 資料の上でのキー操作 */
  const DECK_KEYS = {
    ArrowRight: next, PageDown: next, ' ': next, Enter: next,
    ArrowLeft: previous, PageUp: previous, Backspace: previous,
    Home: () => goTo(0), End: () => goTo(slides.length - 1),
    f: toggleFullscreen, s: toggleTimer, r: resetTimer,
    h: () => document.body.classList.toggle('hud-off'),
  };
  /** 埋め込んだアプリを操作している間も効くキー（アプリの入力を邪魔しないものだけ） */
  const FRAME_KEYS = { PageDown: next, PageUp: previous, ArrowRight: next, ArrowLeft: previous };

  function handleKey(keys, event) {
    // 押しっぱなしでは進めない（進みすぎを防ぐ）
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || isTyping(event.target)) return;
    const action = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  const watchedWindows = new WeakSet();

  /** 埋め込んだアプリの中でキーを押しても、資料を送れるようにする（同じサーバーなので中に届く） */
  function watchFrame(frame) {
    const attach = () => {
      try {
        const win = frame.contentWindow;
        // 同じ画面に二重に付けない（二重だと 1 回のキーで 2 枚進む）
        if (watchedWindows.has(win)) return;
        watchedWindows.add(win);
        win.addEventListener('keydown', (e) => handleKey(FRAME_KEYS, e));
      } catch {
        // 中を触れないとき（別のサーバーを開いたときなど）は、資料の上のキー操作だけで進める
      }
    };
    frame.addEventListener('load', attach);
    attach();
  }

  // ---------- 開始 ----------

  window.addEventListener('resize', fitStage);
  document.addEventListener('keydown', (e) => handleKey(DECK_KEYS, e));
  stage.querySelectorAll('iframe').forEach(watchFrame);
  stage.querySelectorAll('[data-dots]').forEach(buildDots);
  setInterval(renderClock, TICK_MS);

  fitStage();
  const fromHash = Number(location.hash.slice(1));
  goTo(Number.isInteger(fromHash) && fromHash >= 1 ? fromHash - 1 : 0);
})();
