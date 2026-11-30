'use strict';
// またたび 発表資料の操作：スライド送り、段階表示、発表者用の時計、場面に合わせた演出、デモの山場への反応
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
  /** 山場の演出：続く時間、花びらの数、次に反応するまでの間隔 */
  const BLOOM_MS = 5200;
  const PETAL_COUNT = 26;
  const BLOOM_COOLDOWN_MS = 3000;
  /** アプリの記録結果に出る「装いが変わった」「ひとめぐりした」の表示。これが出たら山場とみなす */
  const CLIMAX_SELECTOR = '#modal:not([hidden]) .rank-up, #modal:not([hidden]) .route-done';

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
  const burst = document.getElementById('burst');
  /** 「育つスタンプ」の段階 */
  const growthStages = Array.from(document.querySelectorAll('#growth li'));
  /** 前後のスライドで同じ役目の部品をつなげて動かせるブラウザか */
  const canMorph = typeof document.startViewTransition === 'function';

  let current = 0;
  const timer = { running: false, startedAt: 0, carried: 0 };
  let bloomTimer = 0;
  let lastBloomAt = 0;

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
    fragments[index].forEach((el, i) => {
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

  /** いまのスライドと段階を画面に反映する */
  function update() {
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

  /** 別のスライドへ移る。できるブラウザでは、同じ役目の部品をつなげて動かす */
  function goTo(index) {
    const target = Math.min(slides.length - 1, Math.max(0, index));
    if (target === current) return update();
    current = target;
    if (!canMorph) return update();
    const transition = document.startViewTransition(update);
    // 画面が隠れているときなどは切り替えの動きが省かれる。表示は update で済んでいるので、そのまま続ける
    transition.finished.catch(() => {});
    transition.ready.catch(() => {});
  }

  function next() {
    startTimerIfIdle();
    if (shownCount[current] < fragments[current].length) {
      shownCount[current] += 1;
      update();
    } else {
      goTo(current + 1);
    }
  }

  function previous() {
    if (shownCount[current] > 0) {
      shownCount[current] -= 1;
      update();
    } else if (current > 0) {
      shownCount[current - 1] = fragments[current - 1].length;
      goTo(current - 1);
    }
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

  // ---------- デモの山場：アプリの変化に、資料が反応する ----------

  /** 花びらを、スマホのまわりに散らす（位置と出る順は毎回変える） */
  function scatterPetals() {
    const petals = Array.from({ length: PETAL_COUNT }, () => {
      const petal = document.createElement('span');
      petal.style.left = `${Math.random() * 100}%`;
      petal.style.top = `${30 + Math.random() * 65}%`;
      petal.style.animationDelay = `${Math.random() * 1600}ms`;
      return petal;
    });
    burst.replaceChildren(...petals);
  }

  /** 山場の演出を出す。デモ（利用者）のスライドを表示しているときだけ */
  function celebrate() {
    const now = Date.now();
    if (!burst || !slides[current].contains(burst) || now - lastBloomAt < BLOOM_COOLDOWN_MS) return;
    lastBloomAt = now;
    clearTimeout(bloomTimer);
    scatterPetals();
    document.body.classList.add('bloom');
    bloomTimer = setTimeout(() => {
      document.body.classList.remove('bloom');
      burst.replaceChildren();
    }, BLOOM_MS);
  }

  /** 埋め込んだアプリを見張り、装いが変わったとき・ひとめぐりしたときに演出を出す（同じサーバーなので中を見られる） */
  function watchClimax(frame) {
    const attach = () => {
      try {
        const body = frame.contentDocument.body;
        let rank = Number(body.dataset.rank) || 0;
        let shown = false;
        new frame.contentWindow.MutationObserver(() => {
          const nowRank = Number(body.dataset.rank) || 0;
          // 起動時やログイン時（0 からの変化）は山場ではない
          const rankUp = rank > 0 && nowRank > rank;
          rank = nowRank;
          const climax = Boolean(body.querySelector(CLIMAX_SELECTOR));
          if (rankUp || (climax && !shown)) celebrate();
          shown = climax;
        }).observe(body, { attributes: true, attributeFilter: ['data-rank', 'hidden'], childList: true, subtree: true });
      } catch {
        // 中を見られないときは、B キーで手動で演出を出す
      }
    };
    frame.addEventListener('load', attach);
    if (frame.contentDocument && frame.contentDocument.readyState === 'complete') attach();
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
    f: toggleFullscreen, s: toggleTimer, r: resetTimer, b: celebrate,
    h: () => document.body.classList.toggle('hud-off'),
    k: () => document.body.classList.toggle('hint-on'),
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

  // ---------- 順に動かす部品の準備 ----------

  /** data-dots の数だけ点を並べる（テスト 1 件を 1 つの点で表す） */
  function buildDots(box) {
    const dots = Array.from({ length: Number(box.dataset.dots) }, () => {
      const dot = document.createElement('span');
      dot.className = 'step';
      return dot;
    });
    box.replaceChildren(...dots);
  }

  /** data-stagger="始まり,間隔"（ミリ秒）の中にある .step を、順にずらして動かす */
  function applyStagger(box) {
    const [start, gap] = box.dataset.stagger.split(',').map(Number);
    box.querySelectorAll('.step').forEach((el, i) => { el.style.animationDelay = `${start + i * gap}ms`; });
  }

  // ---------- 開始 ----------

  document.documentElement.classList.toggle('vt', canMorph);
  window.addEventListener('resize', fitStage);
  document.addEventListener('keydown', (e) => handleKey(DECK_KEYS, e));
  stage.querySelectorAll('iframe').forEach(watchFrame);
  if (burst) watchClimax(burst.parentElement.querySelector('iframe'));
  stage.querySelectorAll('[data-dots]').forEach(buildDots);
  stage.querySelectorAll('[data-stagger]').forEach(applyStagger);
  setInterval(renderClock, TICK_MS);

  fitStage();
  const fromHash = Number(location.hash.slice(1));
  current = Number.isInteger(fromHash) && fromHash >= 1 ? Math.min(slides.length - 1, fromHash - 1) : 0;
  update();
})();
