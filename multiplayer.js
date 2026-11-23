/**
 * CYBER ARENA // Serverless P2P Multiplayer & Event Raid Boss System
 * Built on PeerJS (WebRTC DataChannel, Host-Authoritative Star Topology)
 *
 * Modes:
 *  - pvp_dm     : PvP Deathmatch (1v1 - 6 players, first to 10 kills, respawn + map pickups)
 *  - pvp_duel   : PvP Round Duel (1v1 - 6 players, first to 5 rounds, intermission shop)
 *  - coop_wave  : Co-op Wave Survival (1 - 6 players, scaled waves, 10s ally respawn)
 *  - event_boss : Event Raid Boss "APEX OVERLORD" (1 - 6 players / soloable, 3 phases, ¥1,200 prep)
 */

(function () {
  const ROOM_PREFIX = 'cyber-arena-p2p-v1-';
  const MAX_PLAYERS = 6;
  const DM_TARGET_KILLS = 10;
  const DUEL_TARGET_ROUNDS = 5;
  const SYNC_INTERVAL = 0.05; // 20Hz state sync

  const PLAYER_COLORS = [
    { hex: 0x00f0ff, css: '#00f0ff' },
    { hex: 0xff0066, css: '#ff0066' },
    { hex: 0xffdd00, css: '#ffdd00' },
    { hex: 0x00ff88, css: '#00ff88' },
    { hex: 0xbb44ff, css: '#bb44ff' },
    { hex: 0xff7700, css: '#ff7700' }
  ];

  // Well-spaced arena spawn points with facing yaw toward center
  const SPAWN_POINTS = [
    { x: 0, z: 36, yaw: 0 },
    { x: 0, z: -36, yaw: Math.PI },
    { x: 36, z: 0, yaw: Math.PI * 0.5 },
    { x: -36, z: 0, yaw: -Math.PI * 0.5 },
    { x: 30, z: 30, yaw: Math.PI * 0.25 },
    { x: -30, z: -30, yaw: -Math.PI * 0.75 },
    { x: -30, z: 30, yaw: -Math.PI * 0.25 },
    { x: 30, z: -30, yaw: Math.PI * 0.75 }
  ];

  const MODE_LABELS = {
    pvp_dm: 'PvP デスマッチ',
    pvp_duel: 'PvP デュエル',
    coop_wave: 'Co-op 協力ウェーブ',
    event_boss: '超強ボス討伐'
  };

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  function createNameplateSprite(name, colorCss) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 72;
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(2.8, 0.78, 1);

    function redraw(hp, maxHp, isAlly) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(5, 10, 22, 0.78)';
      ctx.fillRect(14, 6, 228, 34);
      ctx.strokeStyle = isAlly ? '#00ff88' : colorCss;
      ctx.lineWidth = 2;
      ctx.strokeRect(14, 6, 228, 34);

      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name.slice(0, 14), 128, 23);

      // HP bar underneath
      const ratio = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
      ctx.fillStyle = 'rgba(20, 10, 20, 0.85)';
      ctx.fillRect(28, 46, 200, 14);
      ctx.fillStyle = isAlly ? '#00ff88' : (ratio > 0.35 ? '#ff3366' : '#ffaa00');
      ctx.fillRect(30, 48, Math.round(196 * ratio), 10);
      tex.needsUpdate = true;
    }

    redraw(100, 100, false);
    return { sprite, redraw };
  }

  // Build 3D Cyber Trooper avatar for a remote player (head & body tagged for PvP raycasting)
  function createRemoteAvatar(playerId, name, colorInfo, isAlly) {
    const group = new THREE.Group();
    const hitMeshes = [];

    const bodyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(colorInfo.hex).lerp(new THREE.Color(0x0c1424), 0.72),
      emissive: colorInfo.hex,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.65
    });
    // Invisible hit volumes (body / head) — the visible model is a single seamless box
    const hitBoxMat = new THREE.MeshBasicMaterial({ visible: false });

    function addHitPart(geo, x, y, z, isHead) {
      const m = new THREE.Mesh(geo, hitBoxMat);
      m.position.set(x, y, z);
      m.userData = { remotePlayerId: playerId, isHead };
      group.add(m);
      hitMeshes.push(m);
      return m;
    }

    // Simple cuboid avatar (feet 0 .. top 2.25)
    const visual = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.25, 0.55), bodyMat);
    visual.position.set(0, 1.125, 0);
    visual.castShadow = true;
    visual.raycast = () => {};
    group.add(visual);

    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.81, 2.26, 0.56)),
      new THREE.LineBasicMaterial({ color: colorInfo.hex })
    );
    outline.position.set(0, 1.125, 0);
    group.add(outline);

    // Visor + glowing eyes on the front face (players face -Z)
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.2, 0.04), new THREE.MeshBasicMaterial({ color: 0x050a14 }));
    visor.position.set(0, 1.93, -0.29);
    visor.raycast = () => {};
    group.add(visor);
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    [-1, 1].forEach(side => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), eyeMat);
      eye.position.set(side * 0.18, 1.93, -0.31);
      eye.scale.set(0.85, 1.25, 0.28);
      eye.raycast = () => {};
      group.add(eye);
    });

    // Body: 0 .. 1.62, Head (critical): 1.62 .. 2.25
    addHitPart(new THREE.BoxGeometry(0.8, 1.62, 0.55), 0, 0.81, 0, false);
    addHitPart(new THREE.BoxGeometry(0.8, 0.63, 0.55), 0, 1.935, 0, true);

    // Nameplate + HP bar above head
    const plate = createNameplateSprite(name, colorInfo.css);
    plate.sprite.position.set(0, 2.75, 0);
    group.add(plate.sprite);

    scene.add(group);
    return {
      group,
      hitMeshes,
      redrawPlate: plate.redraw,
      isAlly
    };
  }

  // ==================== MULTIPLAYER CONTROLLER ====================
  const mp = {
    active: false,        // true while in an active multiplayer or Event Boss match
    inLobby: false,
    isHost: false,
    soloEvent: false,     // true when running Event Boss solo without PeerJS
    mode: 'pvp_dm',
    roomCode: '',
    localId: 'local',
    localName: 'CYBER_PILOT',

    // PeerJS state
    peer: null,
    hostConn: null,       // Guest -> Host DataConnection
    connections: new Map(), // Host: peerId -> DataConnection

    // Roster & Remote Entities
    players: new Map(),   // id -> { id, name, colorIdx, isHost, kills, deaths, roundsWon, damageDealt, hp, maxHp, alive, x, y, z, yaw, pitch, weaponIdx, sliding, readyNext }
    remoteAvatars: new Map(), // id -> { avatar, targetPos, targetYaw, lastHp, lastMaxHp }
    syncedEnemyTargets: new Map(), // Guest: enemyId -> { x, y, z, yaw }

    // Match State
    localDead: false,
    respawnTimer: 0,
    spectateAngle: 0,
    syncTimer: 0,
    dmPickupTimer: 8.0,

    // PvP Duel Round State
    duelRound: 1,
    duelPhase: 'fight', // 'countdown' | 'fight' | 'shop' | 'over'
    duelTimer: 0,

    // Event Boss State
    eventPrepActive: false,
    eventPrepTimer: 15.0,
    eventBossSpawned: false,
    matchStartTime: 0,

    isPvP() {
      return this.mode === 'pvp_dm' || this.mode === 'pvp_duel';
    },

    isCoop() {
      return this.mode === 'coop_wave' || this.mode === 'event_boss';
    },

    isGuest() {
      return this.active && !this.isHost;
    },

    getPlayerCount() {
      return Math.max(1, this.players.size);
    },

    getCoopHpScale(isRaidBoss) {
      const n = this.getPlayerCount();
      return isRaidBoss ? (1 + (n - 1) * 0.75) : (1 + (n - 1) * 0.45);
    },

    getCoopCountScale() {
      const n = this.getPlayerCount();
      return 1 + (n - 1) * 0.4;
    },

    // ==================== LOBBY UI & CONNECTION ====================
    setStatus(elId, msg, isError = false) {
      const el = document.getElementById(elId);
      if (!el) return;
      el.textContent = msg;
      el.classList.toggle('error', isError);
    },

    openLobbyModal() {
      document.getElementById('menu-overlay').classList.add('hidden');
      document.getElementById('victory-overlay').classList.add('hidden');
      document.getElementById('multi-overlay').classList.remove('hidden');
      const savedName = storageGet('cyber_arena_player_name');
      const nameInput = document.getElementById('mp-player-name');
      if (savedName && !nameInput.value) nameInput.value = savedName;
      if (!this.inLobby) this.showSetupStep('choose');
      this.updateLobbyView();
    },

    closeLobbyModal() {
      if (this.inLobby && !this.active) {
        this.disconnectAndReset();
      }
      document.getElementById('multi-overlay').classList.add('hidden');
      if (!game.running) {
        document.getElementById('menu-overlay').classList.remove('hidden');
      }
    },

    readPlayerName() {
      const raw = (document.getElementById('mp-player-name').value || '').trim();
      const clean = raw || `PILOT_${Math.floor(100 + Math.random() * 900)}`;
      this.localName = clean.slice(0, 14);
      storageSet('cyber_arena_player_name', this.localName);
      return this.localName;
    },

    createRoom() {
      if (typeof Peer === 'undefined') {
        this.setStatus('mp-setup-status', 'PeerJSの読み込みに失敗しました。オフライン環境では「1人でボスに挑戦」をご利用ください。', true);
        return;
      }
      this.disconnectAndReset();
      this.readPlayerName();
      this.isHost = true;
      this.soloEvent = false;
      this.roomCode = generateRoomCode();
      this.setStatus('mp-setup-status', `ルーム ${this.roomCode} を作成中...`);

      const peerId = ROOM_PREFIX + this.roomCode;
      const peer = new Peer(peerId);
      this.peer = peer;

      peer.on('open', (id) => {
        this.localId = id;
        this.inLobby = true;
        this.players.clear();
        this.players.set(id, this.makePlayerRecord(id, this.localName, 0, true));
        this.setStatus('mp-setup-status', '');
        this.setStatus('mp-lobby-status', 'ルーム作成完了！コードを共有して参加を待つか、このまま出撃できます。');
        this.updateLobbyView();
      });

      peer.on('connection', (conn) => {
        if (this.players.size >= MAX_PLAYERS) {
          conn.on('open', () => {
            conn.send({ type: 'error', msg: 'ルームが満員です（最大6人）' });
            setTimeout(() => conn.close(), 200);
          });
          return;
        }
        this.setupHostConnection(conn);
      });

      peer.on('error', (err) => {
        const msg = err.type === 'unavailable-id'
          ? 'ルームコードが重複しました。もう一度お試しください。'
          : `接続エラー: ${err.message || err.type}`;
        this.setStatus(this.inLobby ? 'mp-lobby-status' : 'mp-setup-status', msg, true);
      });
    },

    joinRoom() {
      if (typeof Peer === 'undefined') {
        this.setStatus('mp-setup-status', 'PeerJSの読み込みに失敗しました。ネットワーク接続を確認してください。', true);
        return;
      }
      const code = (document.getElementById('mp-join-code').value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length < 4) {
        this.setStatus('mp-setup-status', 'ルームコードを入力してください（6文字）', true);
        return;
      }
      this.disconnectAndReset();
      this.readPlayerName();
      this.isHost = false;
      this.soloEvent = false;
      this.roomCode = code;
      this.setStatus('mp-setup-status', `ルーム ${code} に接続中...`);

      const peer = new Peer();
      this.peer = peer;

      peer.on('open', (id) => {
        this.localId = id;
        const conn = peer.connect(ROOM_PREFIX + code, { reliable: true });
        this.hostConn = conn;

        conn.on('open', () => {
          this.inLobby = true;
          conn.send({ type: 'join', name: this.localName });
          this.setStatus('mp-setup-status', '');
          this.setStatus('mp-lobby-status', 'ホストに接続しました。開始を待っています...');
          this.updateLobbyView();
        });

        conn.on('data', (data) => this.handleGuestMessage(data));

        conn.on('close', () => {
          const wasActive = this.active;
          this.disconnectAndReset();
          if (wasActive) {
            quitToTitle();
            showAnnouncement('ホストとの接続が切断されました');
          } else {
            this.openLobbyModal();
            this.setStatus('mp-setup-status', 'ホストとの接続が切れました。', true);
          }
        });

        conn.on('error', (err) => {
          this.setStatus('mp-setup-status', `接続失敗: ${err.message || err.type}`, true);
        });
      });

      peer.on('error', (err) => {
        const msg = err.type === 'peer-unavailable'
          ? `ルーム「${code}」が見つかりません。コードを確認してください。`
          : `接続エラー: ${err.message || err.type}`;
        this.setStatus(this.inLobby ? 'mp-lobby-status' : 'mp-setup-status', msg, true);
      });
    },

    // Launch Event Raid Boss immediately in solo mode without needing PeerJS/network
    startSoloEventBoss() {
      this.disconnectAndReset();
      this.readPlayerName();
      this.isHost = true;
      this.soloEvent = true;
      this.mode = 'event_boss';
      this.roomCode = 'SOLO';
      this.localId = 'local';
      this.players.clear();
      this.players.set(this.localId, this.makePlayerRecord(this.localId, this.localName, 0, true));
      this.startMatchAsHost();
    },

    makePlayerRecord(id, name, colorIdx, isHost) {
      return {
        id,
        name,
        colorIdx: colorIdx % PLAYER_COLORS.length,
        isHost: !!isHost,
        kills: 0,
        deaths: 0,
        roundsWon: 0,
        damageDealt: 0,
        hp: 100,
        maxHp: 100,
        alive: true,
        x: 0,
        y: 2.2,
        z: 22,
        yaw: 0,
        pitch: 0,
        weaponIdx: 0,
        sliding: false,
        readyNext: false
      };
    },

    setupHostConnection(conn) {
      this.connections.set(conn.peer, conn);

      conn.on('data', (data) => this.handleHostMessage(conn.peer, data));

      conn.on('close', () => {
        const leaving = this.players.get(conn.peer);
        this.connections.delete(conn.peer);
        this.players.delete(conn.peer);
        this.removeRemoteAvatar(conn.peer);
        if (leaving && this.active) {
          addKillFeed(`${leaving.name} が退出`, false, 0, 1);
          if (this.mode === 'pvp_duel' && this.duelPhase === 'fight') {
            this.checkDuelRoundEnd();
          }
          if (this.isCoop()) {
            this.checkCoopTeamWipe();
          }
        }
        this.broadcastLobbyState();
        this.updateLobbyView();
        this.renderScoreboard();
      });
    },

    sendToAll(msg, excludeId = null) {
      if (!this.isHost) return;
      for (const [peerId, conn] of this.connections.entries()) {
        if (peerId !== excludeId && conn.open) {
          conn.send(msg);
        }
      }
    },

    sendToPeer(peerId, msg) {
      const conn = this.connections.get(peerId);
      if (conn && conn.open) conn.send(msg);
    },

    sendToHost(msg) {
      if (this.hostConn && this.hostConn.open) {
        this.hostConn.send(msg);
      }
    },

    broadcastLobbyState() {
      if (!this.isHost || this.soloEvent) return;
      const list = Array.from(this.players.values()).map(pl => ({
        id: pl.id,
        name: pl.name,
        colorIdx: pl.colorIdx,
        isHost: pl.isHost,
        kills: pl.kills,
        deaths: pl.deaths,
        roundsWon: pl.roundsWon,
        damageDealt: pl.damageDealt,
        alive: pl.alive
      }));
      this.sendToAll({
        type: 'lobby_state',
        roomCode: this.roomCode,
        mode: this.mode,
        players: list,
        started: this.active
      });
    },

    // Setup sub-steps: 'choose' -> 'create' | 'join'
    showSetupStep(step) {
      ['choose', 'create', 'join'].forEach(name => {
        const el = document.getElementById(`mp-step-${name}`);
        if (el) el.classList.toggle('hidden', name !== step);
      });
      this.setStatus('mp-setup-status', '');
      if (step === 'join') {
        const input = document.getElementById('mp-join-code');
        if (input) setTimeout(() => input.focus(), 0);
      }
    },

    updateLobbyView() {
      const setupView = document.getElementById('mp-setup-view');
      const roomView = document.getElementById('mp-room-view');
      if (!this.inLobby) {
        setupView.classList.remove('hidden');
        roomView.classList.add('hidden');
        return;
      }
      setupView.classList.add('hidden');
      roomView.classList.remove('hidden');

      document.getElementById('mp-room-code-display').textContent = this.roomCode;
      const modeSelect = document.getElementById('mp-lobby-mode-select');
      modeSelect.value = this.mode;
      modeSelect.disabled = !this.isHost;

      const startBtn = document.getElementById('mp-start-match-btn');
      startBtn.classList.toggle('hidden', !this.isHost);
      if (this.isHost) {
        const needsTwo = this.isPvP() && this.players.size < 2;
        startBtn.disabled = needsTwo;
        startBtn.textContent = needsTwo ? '対戦相手の参加を待っています（2人以上必要）' : 'ゲーム開始';
      }

      const guide = document.getElementById('mp-room-guide');
      if (guide) {
        if (this.isHost) {
          const others = this.players.size - 1;
          guide.innerHTML = others > 0
            ? `<strong>${others}人が参加中。</strong>準備ができたら「ゲーム開始」を押してください`
            : '<strong>下のルームコードを友だちに送ってください。</strong>友だちが「ルームに参加する」でコードを入力すると、ここに表示されます';
        } else {
          guide.innerHTML = '<strong>参加しました。</strong>ホストがゲームを開始するまでお待ちください';
        }
      }

      document.getElementById('mp-player-count').textContent = String(this.players.size);
      const listEl = document.getElementById('mp-player-list');
      listEl.innerHTML = '';
      for (const pl of this.players.values()) {
        const color = PLAYER_COLORS[pl.colorIdx % PLAYER_COLORS.length];
        const row = document.createElement('div');
        row.className = 'mp-player-row';
        row.innerHTML = `
          <span class="sb-name">
            <span class="sb-dot" style="background:${color.css}"></span>
            ${this.escapeHtml(pl.name)}${pl.id === this.localId ? ' (あなた)' : ''}
          </span>
          <span class="mp-player-tag ${pl.isHost ? 'host' : ''}">${pl.isHost ? 'HOST' : 'GUEST'}</span>
        `;
        listEl.appendChild(row);
      }
    },

    escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[ch]));
    },

    // ==================== MATCH START & SPAWNING ====================
    startMatchAsHost() {
      if (!this.isHost) return;
      if (this.isPvP() && this.players.size < 2) {
        this.setStatus('mp-lobby-status', 'PvPモードは2人以上必要です。ルームコードを共有してください。', true);
        return;
      }

      // Reset scores for all players
      let idx = 0;
      const assignments = {};
      for (const pl of this.players.values()) {
        pl.kills = 0;
        pl.deaths = 0;
        pl.roundsWon = 0;
        pl.damageDealt = 0;
        pl.hp = 100;
        pl.maxHp = 100;
        pl.alive = true;
        pl.readyNext = false;
        const sp = SPAWN_POINTS[idx % SPAWN_POINTS.length];
        pl.x = sp.x;
        pl.y = 2.2;
        pl.z = sp.z;
        pl.yaw = sp.yaw;
        assignments[pl.id] = idx;
        idx++;
      }

      this.duelRound = 1;
      this.duelPhase = 'fight';
      this.duelTimer = 0;
      this.dmPickupTimer = 6.0;
      this.eventPrepActive = false;
      this.eventBossSpawned = false;
      this.matchStartTime = performance.now();

      this.broadcastLobbyState();
      this.sendToAll({
        type: 'match_start',
        mode: this.mode,
        assignments,
        players: Array.from(this.players.values())
      });

      this.beginLocalMatch(this.mode, assignments[this.localId] || 0);

      // Kick off mode-specific host logic
      if (this.mode === 'pvp_dm') {
        showAnnouncement(`DEATHMATCH START! (${DM_TARGET_KILLS}キル先取)`);
        spawnHealthPickup(0, 0);
        this.broadcastPickup(0, 0);
      } else if (this.mode === 'pvp_duel') {
        this.startDuelRound(1);
      } else if (this.mode === 'coop_wave') {
        startWave(1);
      } else if (this.mode === 'event_boss') {
        this.startEventBossPrep();
      }
    },

    beginLocalMatch(mode, spawnIdx) {
      this.active = true;
      this.mode = mode;
      this.localDead = false;
      this.respawnTimer = 0;
      this.syncedEnemyTargets.clear();
      this.clearAllRemoteAvatars();

      resetAndStartGame(true);

      // Position local player at assigned spawn point
      const sp = SPAWN_POINTS[spawnIdx % SPAWN_POINTS.length];
      game.player.pos.set(sp.x, game.player.eyeHeight, sp.z);
      game.player.yaw = sp.yaw;
      game.player.pitch = 0;
      game.player.invulnTimer = 1.5;

      // Mode-specific initial credits & UI
      if (mode === 'pvp_dm') {
        game.credits = 0;
        game.intermission = false;
      } else if (mode === 'pvp_duel') {
        game.credits = 150;
        game.intermission = false;
      } else if (mode === 'coop_wave') {
        game.credits = 150;
      } else if (mode === 'event_boss') {
        game.credits = 1200;
        game.intermission = true;
        game.intermissionTimer = 15.0;
        document.getElementById('shop-prompt').classList.remove('hidden');
      }

      updateTopHUD();
      updateHealthHUD();
      updateStatusTags();

      // Build avatars for all remote players
      for (const pl of this.players.values()) {
        if (pl.id !== this.localId) {
          this.ensureRemoteAvatar(pl);
        }
      }

      document.getElementById('mp-banner').classList.remove('hidden');
      document.getElementById('respawn-overlay').classList.add('hidden');
      this.updateMpBanner();
      this.renderScoreboard();
    },

    ensureRemoteAvatar(pl) {
      if (pl.id === this.localId) return null;
      let entry = this.remoteAvatars.get(pl.id);
      if (!entry) {
        const colorInfo = PLAYER_COLORS[pl.colorIdx % PLAYER_COLORS.length];
        const avatar = createRemoteAvatar(pl.id, pl.name, colorInfo, this.isCoop());
        avatar.group.position.set(pl.x || 0, Math.max(0, (pl.y || 2.2) - 2.2), pl.z || 0);
        entry = {
          avatar,
          targetPos: new THREE.Vector3(pl.x || 0, Math.max(0, (pl.y || 2.2) - 2.2), pl.z || 0),
          targetYaw: pl.yaw || 0,
          lastHp: pl.hp || 100,
          lastMaxHp: pl.maxHp || 100
        };
        this.remoteAvatars.set(pl.id, entry);
      }
      return entry;
    },

    removeRemoteAvatar(id) {
      const entry = this.remoteAvatars.get(id);
      if (entry) {
        removeAndDispose(entry.avatar.group);
        this.remoteAvatars.delete(id);
      }
    },

    clearAllRemoteAvatars() {
      for (const id of Array.from(this.remoteAvatars.keys())) {
        this.removeRemoteAvatar(id);
      }
    },

    // ==================== MODE CONTROLLERS (HOST) ====================
    startEventBossPrep() {
      this.eventPrepActive = true;
      this.eventPrepTimer = 15.0;
      this.eventBossSpawned = false;
      game.intermission = true;
      game.intermissionTimer = 15.0;
      game.enemiesRemainingToSpawn = 0;
      sfx.setBgmIntensity(false);
      document.getElementById('shop-prompt').classList.remove('hidden');
      const msg = 'EVENT RAID // 準備時間15秒！[B]で¥1,200分の強化を購入（[N]で即開始）';
      showAnnouncement(msg);
      this.sendToAll({ type: 'event_prep', timer: 15.0, msg });
    },

    spawnEventRaidBoss() {
      if (!this.isHost || this.eventBossSpawned) return;
      this.eventPrepActive = false;
      this.eventBossSpawned = true;
      game.intermission = false;
      document.getElementById('shop-prompt').classList.add('hidden');
      if (game.inShop) closeShop();
      sfx.setBgmIntensity(true);

      spawnEnemy('raidBoss');
      spawnEnemy('runner', true);
      spawnEnemy('runner', true);
      const msg = 'APEX OVERLORD 降臨 // PHASE 1: SIEGE PROTOCOL!';
      showAnnouncement(msg);
      sfx.playExplosion();
      game.shakeIntensity = 0.45;
      this.sendToAll({ type: 'event_boss_start', msg });
      updateTopHUD();
      updateBossHUD();
    },

    onRaidBossDefeated() {
      if (!this.isHost || !this.active) return;
      // Clear remaining minions with dramatic chain blasts
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i];
        spawnHitParticles(e.group.position, e.color, 20);
        removeAndDispose(e.group);
      }
      enemies.length = 0;
      enemyProjectiles.forEach(pr => removeAndDispose(pr.mesh));
      enemyProjectiles.length = 0;
      meteorStrikes.forEach(ms => removeAndDispose(ms.mesh));
      meteorStrikes.length = 0;
      updateBossHUD();

      const elapsed = ((performance.now() - this.matchStartTime) / 1000).toFixed(1);
      const title = 'RAID CLEARED!';
      const subtitle = `APEX OVERLORD 討伐完了！ クリアタイム: ${elapsed}秒`;
      this.endMatch(true, title, subtitle);
    },

    startDuelRound(roundNum) {
      if (!this.isHost) return;
      this.duelRound = roundNum;
      this.duelPhase = 'fight';
      this.duelTimer = 0;
      game.intermission = false;
      document.getElementById('shop-prompt').classList.add('hidden');
      if (game.inShop) closeShop();

      // Clear leftover projectiles/pickups
      playerRockets.forEach(r => removeAndDispose(r.mesh));
      playerRockets.length = 0;
      grenades.forEach(g => removeAndDispose(g.mesh));
      grenades.length = 0;
      pickups.forEach(pk => removeAndDispose(pk.mesh));
      pickups.length = 0;
      spawnHealthPickup(0, 0);

      let idx = 0;
      const spawns = {};
      for (const pl of this.players.values()) {
        pl.alive = true;
        pl.hp = pl.maxHp;
        pl.readyNext = false;
        const sp = SPAWN_POINTS[(idx + roundNum) % SPAWN_POINTS.length];
        pl.x = sp.x; pl.y = 2.2; pl.z = sp.z; pl.yaw = sp.yaw;
        spawns[pl.id] = { x: sp.x, y: 2.2, z: sp.z, yaw: sp.yaw };
        idx++;
      }

      this.respawnLocalAt(spawns[this.localId]);
      const msg = `ROUND ${roundNum} // FIGHT! (${DUEL_TARGET_ROUNDS}本先取)`;
      showAnnouncement(msg);
      sfx.setBgmIntensity(true);

      this.sendToAll({
        type: 'duel_round_start',
        round: roundNum,
        spawns,
        msg
      });
      this.broadcastPickup(0, 0);
      this.updateMpBanner();
    },

    checkDuelRoundEnd() {
      if (!this.isHost || this.mode !== 'pvp_duel' || this.duelPhase !== 'fight') return;
      const alive = Array.from(this.players.values()).filter(pl => pl.alive);
      if (alive.length > 1) return;

      const winner = alive[0] || null;
      if (winner) winner.roundsWon++;

      if (winner && winner.roundsWon >= DUEL_TARGET_ROUNDS) {
        this.duelPhase = 'over';
        this.endMatch(
          winner.id === this.localId,
          `${winner.name} WIN!`,
          `デュエル決着！（${winner.roundsWon}勝先取）`
        );
        return;
      }

      // Enter intermission shop phase between rounds
      this.duelPhase = 'shop';
      this.duelTimer = 14.0;
      game.intermission = true;
      game.intermissionTimer = 14.0;
      sfx.setBgmIntensity(false);

      const winCredits = 280;
      const loseCredits = 340;
      const localGain = (winner && winner.id === this.localId) ? winCredits : loseCredits;
      game.credits += localGain;
      updateTopHUD();

      const msg = winner
        ? `ROUND ${this.duelRound} 勝者: ${winner.name}! ([B]ショップで強化 / [N]準備完了)`
        : `ROUND ${this.duelRound} 引き分け! ([B]ショップで強化)`;
      showAnnouncement(msg);
      document.getElementById('shop-prompt').classList.remove('hidden');

      this.sendToAll({
        type: 'duel_round_end',
        round: this.duelRound,
        winnerId: winner ? winner.id : null,
        winnerName: winner ? winner.name : null,
        winCredits,
        loseCredits,
        timer: 14.0,
        msg,
        scores: this.serializeScores()
      });
      this.updateMpBanner();
      this.renderScoreboard();
    },

    checkCoopTeamWipe() {
      if (!this.isHost || !this.isCoop() || !this.active) return;
      const anyAlive = Array.from(this.players.values()).some(pl => pl.alive);
      if (!anyAlive) {
        const sub = this.mode === 'event_boss'
          ? '全員ダウン… APEX OVERLORD の討伐に失敗しました'
          : `WAVE ${game.wave} で全員ダウンしました`;
        this.endMatch(false, 'MISSION FAILED', sub);
      }
    },

    endMatch(victory, title, subtitle) {
      const scores = this.serializeScores();
      if (this.isHost) {
        this.sendToAll({ type: 'match_over', victory, title, subtitle, scores });
      }
      this.showVictoryScreen(victory, title, subtitle, scores);
    },

    showVictoryScreen(victory, title, subtitle, scores) {
      game.gameOver = true;
      game.running = false;
      game.inShop = false;
      game.intermission = false;
      mouseDownLeft = false;
      mouseDownRight = false;
      setAds(false);
      sfx.stopBGM();
      if (document.pointerLockElement) document.exitPointerLock();

      document.getElementById('shop-overlay').classList.add('hidden');
      document.getElementById('respawn-overlay').classList.add('hidden');
      document.getElementById('scoreboard-overlay').classList.add('hidden');
      document.getElementById('mp-banner').classList.add('hidden');

      const badge = document.getElementById('victory-badge');
      badge.textContent = victory ? 'MISSION ACCOMPLISHED' : 'MATCH COMPLETE';
      badge.className = 'cyber-badge' + (victory ? '' : ' danger');
      const titleEl = document.getElementById('victory-title');
      titleEl.textContent = title;
      titleEl.className = 'game-title' + (victory ? '' : ' danger-text');
      document.getElementById('victory-subtitle').textContent = subtitle;
      this.renderScoreboardRows(document.getElementById('victory-scoreboard'), scores);

      const lobbyBtn = document.getElementById('victory-lobby-btn');
      lobbyBtn.textContent = this.soloEvent ? 'もう一度挑戦する' : 'ロビーに戻る';
      document.getElementById('victory-overlay').classList.remove('hidden');
    },

    // ==================== GAME.JS HOOKS ====================
    getRemoteHitMeshes() {
      const list = [];
      for (const [id, entry] of this.remoteAvatars.entries()) {
        const pl = this.players.get(id);
        if (pl && pl.alive) {
          list.push(...entry.avatar.hitMeshes);
        }
      }
      return list;
    },

    checkRocketHitRemote(prevPos, curPos, segDx, segDy, segDz, segHorizLenSq) {
      let bestT = Infinity;
      for (const [id, entry] of this.remoteAvatars.entries()) {
        const pl = this.players.get(id);
        if (!pl || !pl.alive) continue;
        const ap = entry.avatar.group.position;
        const t = segHorizLenSq > 1e-6
          ? Math.max(0, Math.min(1, ((ap.x - prevPos.x) * segDx + (ap.z - prevPos.z) * segDz) / segHorizLenSq))
          : 0;
        const hx = prevPos.x + segDx * t;
        const hy = prevPos.y + segDy * t;
        const hz = prevPos.z + segDz * t;
        if (Math.hypot(ap.x - hx, ap.z - hz) < 1.15 && hy >= ap.y - 0.2 && hy <= ap.y + 2.4 && t < bestT) {
          bestT = t;
        }
      }
      return bestT;
    },

    showLocalHitFeedback(point, dmg, isHead, silentHit = false, forceHeadshotMarker = false) {
      if (!silentHit) sfx.playHit(isHead);
      spawnHitParticles(point, isHead ? 0xffdd00 : 0x00f0ff, isHead ? 12 : 6);
      spawnFloatingDamage(point, dmg, isHead);
      const hm = HUD.hitmarker;
      hm.classList.remove('hidden');
      hm.classList.toggle('headshot', isHead || forceHeadshotMarker);
      if (hitmarkerTimeout) clearTimeout(hitmarkerTimeout);
      hitmarkerTimeout = setTimeout(() => {
        hm.classList.add('hidden');
        hitmarkerTimeout = null;
      }, 130);
    },

    onLocalHitPlayer(targetId, dmg, isHead, point, weaponName, silentHit = false, forceHeadshotMarker = false) {
      if (!this.isPvP()) return;
      const target = this.players.get(targetId);
      if (!target || !target.alive) return;
      this.showLocalHitFeedback(point, dmg, isHead, silentHit, forceHeadshotMarker);

      const me = this.players.get(this.localId);
      if (me) me.damageDealt += dmg;

      const payload = {
        type: 'pvp_hit',
        targetId,
        attackerId: this.localId,
        attackerName: this.localName,
        dmg,
        isHead,
        sourcePos: [game.player.pos.x, game.player.pos.y, game.player.pos.z],
        weaponName
      };
      if (this.isHost) {
        this.applyAuthoritativePvpHit(payload);
      } else {
        this.sendToHost(payload);
      }
    },

    onGuestHitEnemy(enemy, dmg, isHead, point, silentHit = false, forceHeadshotMarker = false) {
      this.showLocalHitFeedback(point, dmg, isHead, silentHit, forceHeadshotMarker);
      this.sendToHost({
        type: 'enemy_hit',
        enemyId: enemy.id,
        dmg,
        isHead,
        point: [point.x, point.y, point.z]
      });
    },

    onLocalTracer(start, end, color) {
      const msg = {
        type: 'fx_tracer',
        fromId: this.localId,
        start: [start.x, start.y, start.z],
        end: [end.x, end.y, end.z],
        color
      };
      if (this.isHost) this.sendToAll(msg);
      else this.sendToHost(msg);
    },

    onLocalRocket(origin, dir, weapon) {
      const msg = {
        type: 'fx_rocket',
        fromId: this.localId,
        origin: [origin.x, origin.y, origin.z],
        dir: [dir.x, dir.y, dir.z],
        color: weapon.color,
        speed: weapon.projectileSpeed || 46
      };
      if (this.isHost) this.sendToAll(msg);
      else this.sendToHost(msg);
    },

    onLocalGrenade(spawnPos, vel) {
      const msg = {
        type: 'fx_grenade',
        fromId: this.localId,
        pos: [spawnPos.x, spawnPos.y, spawnPos.z],
        vel: [vel.x, vel.y, vel.z]
      };
      if (this.isHost) this.sendToAll(msg);
      else this.sendToHost(msg);
    },

    onLocalExplosion(centerPos, radius, baseDmg, color) {
      // Broadcast visual explosion to peers
      const fxMsg = {
        type: 'fx_explosion',
        fromId: this.localId,
        pos: [centerPos.x, centerPos.y, centerPos.z],
        radius,
        color
      };
      if (this.isHost) this.sendToAll(fxMsg);
      else this.sendToHost(fxMsg);

      // In PvP: compute splash damage on remote players
      if (this.isPvP()) {
        for (const [id, entry] of this.remoteAvatars.entries()) {
          const pl = this.players.get(id);
          if (!pl || !pl.alive) continue;
          const targetCenter = entry.avatar.group.position.clone().add(new THREE.Vector3(0, 1.1, 0));
          const d = targetCenter.distanceTo(centerPos);
          if (d <= radius) {
            const falloff = 1 - (d / radius) * 0.55;
            const dmg = Math.round(baseDmg * game.player.dmgMult * falloff);
            if (dmg > 0) {
              this.onLocalHitPlayer(id, dmg, false, targetCenter, 'EXPLOSIVE');
            }
          }
        }
      } else if (this.isGuest()) {
        // Co-op Guest: ask Host to apply authoritative AoE damage to enemies
        this.sendToHost({
          type: 'coop_explosion',
          pos: [centerPos.x, centerPos.y, centerPos.z],
          radius,
          baseDmg: Math.round(baseDmg * game.player.dmgMult)
        });
      }
    },

    onLocalDeath(meta) {
      if (this.localDead) return;
      this.localDead = true;
      mouseDownLeft = false;
      mouseDownRight = false;
      setAds(false);

      const me = this.players.get(this.localId);
      if (me) {
        me.alive = false;
        me.hp = 0;
        me.deaths++;
      }

      const attackerId = meta && meta.attackerId ? meta.attackerId : null;
      const attackerName = meta && meta.attackerName ? meta.attackerName : null;
      const isHead = !!(meta && meta.isHead);

      if (this.isHost) {
        this.handlePlayerDeathAuthoritative(this.localId, attackerId, attackerName, isHead);
      } else {
        this.sendToHost({
          type: 'player_died',
          attackerId,
          attackerName,
          isHead
        });
      }

      if (!game.gameOver) {
        this.showRespawnUI(attackerName);
      }
    },

    recordHostCoopDamage(dmg, killed) {
      const me = this.players.get(this.localId);
      if (!me) return;
      me.damageDealt += dmg;
      if (killed) me.kills++;
    },

    showRespawnUI(killerName = null) {
      const overlay = document.getElementById('respawn-overlay');
      const titleEl = document.getElementById('respawn-title');
      const subEl = document.getElementById('respawn-sub');
      overlay.classList.remove('hidden');

      if (this.mode === 'pvp_dm') {
        this.respawnTimer = 2.5;
        titleEl.textContent = killerName ? `KILLED BY ${killerName}` : 'ELIMINATED';
        subEl.textContent = `リスポーンまで ${this.respawnTimer.toFixed(1)}s...`;
      } else if (this.mode === 'pvp_duel') {
        this.respawnTimer = 0;
        titleEl.textContent = killerName ? `KILLED BY ${killerName}` : 'ELIMINATED';
        subEl.textContent = 'ラウンド決着まで観戦中...';
      } else {
        this.respawnTimer = 10.0;
        titleEl.textContent = 'DOWNED!';
        subEl.textContent = `味方が生存中… ${this.respawnTimer.toFixed(1)}s 後に自動復活`;
      }
    },

    respawnLocalAt(sp) {
      this.localDead = false;
      this.respawnTimer = 0;
      const p = game.player;
      p.pos.set(sp.x, p.eyeHeight, sp.z);
      p.vel.set(0, 0, 0);
      p.yaw = sp.yaw || 0;
      p.pitch = 0;
      p.hp = p.maxHp;
      p.stamina = p.maxStamina;
      p.invulnTimer = 1.8;
      p.isReloading = false;
      p.reloadTimer = 0;
      p.weapons.forEach(w => { w.ammo = w.maxAmmo; });
      HUD.reloadBarWrap.classList.add('hidden');
      updateWeaponHUD();
      updateHealthHUD();
      updateStatusTags();

      const me = this.players.get(this.localId);
      if (me) {
        me.alive = true;
        me.hp = p.hp;
        me.maxHp = p.maxHp;
      }

      document.getElementById('respawn-overlay').classList.add('hidden');
    },

    pickFarthestSpawn(excludeId) {
      let best = SPAWN_POINTS[0];
      let bestMinDist = -1;
      for (const sp of SPAWN_POINTS) {
        let minDist = Infinity;
        for (const pl of this.players.values()) {
          if (pl.id === excludeId || !pl.alive) continue;
          const d = Math.hypot(pl.x - sp.x, pl.z - sp.z);
          if (d < minDist) minDist = d;
        }
        if (minDist > bestMinDist) {
          bestMinDist = minDist;
          best = sp;
        }
      }
      return best;
    },

    handlePlayerDeathAuthoritative(victimId, attackerId, attackerName, isHead) {
      const victim = this.players.get(victimId);
      if (!victim) return;
      victim.alive = false;
      victim.hp = 0;

      if (attackerId && attackerId !== victimId) {
        const killer = this.players.get(attackerId);
        if (killer) {
          killer.kills++;
          if (this.mode === 'pvp_duel') {
            if (attackerId === this.localId) {
              game.credits += 75;
              updateTopHUD();
            } else {
              this.sendToPeer(attackerId, { type: 'bonus_credits', amount: 75 });
            }
          }
          addKillFeed(`${killer.name} → ${victim.name}`, isHead, this.mode === 'pvp_duel' ? 75 : 0, 1);
          this.sendToAll({
            type: 'player_killed',
            victimId,
            victimName: victim.name,
            attackerId,
            attackerName: killer.name,
            isHead,
            scores: this.serializeScores()
          });

          // Check Deathmatch win condition
          if (this.mode === 'pvp_dm' && killer.kills >= DM_TARGET_KILLS) {
            this.endMatch(
              killer.id === this.localId,
              `${killer.name} WIN!`,
              `デスマッチ制覇！（${killer.kills} KILLS）`
            );
            return;
          }
        }
      } else {
        addKillFeed(`${victim.name} がダウン`, false, 0, 1);
        this.sendToAll({
          type: 'player_killed',
          victimId,
          victimName: victim.name,
          attackerId: null,
          attackerName: null,
          isHead: false,
          scores: this.serializeScores()
        });
      }

      if (this.mode === 'pvp_duel') {
        this.checkDuelRoundEnd();
      } else if (this.isCoop()) {
        this.checkCoopTeamWipe();
      }
      this.updateMpBanner();
      this.renderScoreboard();
    },

    applyAuthoritativePvpHit(data) {
      if (!this.isPvP()) return; // no friendly fire outside PvP
      const target = this.players.get(data.targetId);
      if (!target || !target.alive) return;
      const attacker = this.players.get(data.attackerId);
      if (attacker && data.attackerId !== this.localId) {
        attacker.damageDealt += data.dmg;
      }

      if (data.targetId === this.localId) {
        const src = data.sourcePos ? new THREE.Vector3(data.sourcePos[0], data.sourcePos[1], data.sourcePos[2]) : null;
        takePlayerDamage(data.dmg, src, {
          attackerId: data.attackerId,
          attackerName: data.attackerName,
          isHead: data.isHead
        });
      } else {
        this.sendToPeer(data.targetId, {
          type: 'take_damage',
          dmg: data.dmg,
          attackerId: data.attackerId,
          attackerName: data.attackerName,
          sourcePos: data.sourcePos,
          isHead: data.isHead
        });
      }
    },

    // ==================== CO-OP / RAID BOSS HOST HOOKS ====================
    getNearestAlivePlayer(pos) {
      let best = { id: 'local', pos: game.player.pos, feetY: game.player.pos.y - game.player.currentEyeHeight };
      let bestDist = Infinity;
      for (const pl of this.players.values()) {
        if (!pl.alive) continue;
        const px = pl.id === this.localId ? game.player.pos.x : pl.x;
        const py = pl.id === this.localId ? game.player.pos.y : pl.y;
        const pz = pl.id === this.localId ? game.player.pos.z : pl.z;
        const d = Math.hypot(px - pos.x, pz - pos.z);
        if (d < bestDist) {
          bestDist = d;
          best = {
            id: pl.id === this.localId ? 'local' : pl.id,
            pos: pl.id === this.localId ? game.player.pos : new THREE.Vector3(px, py, pz),
            feetY: pl.id === this.localId ? (game.player.pos.y - game.player.currentEyeHeight) : Math.max(0, py - 2.2)
          };
        }
      }
      return best;
    },

    getAllAliveTargets() {
      const list = [];
      for (const pl of this.players.values()) {
        if (!pl.alive) continue;
        if (pl.id === this.localId) {
          list.push({ id: this.localId, pos: game.player.pos });
        } else {
          list.push({ id: pl.id, pos: new THREE.Vector3(pl.x, pl.y, pl.z) });
        }
      }
      return list;
    },

    onHostEnemyMeleeHit(targetId, damage, sourcePos) {
      this.sendToPeer(targetId, {
        type: 'take_damage',
        dmg: damage,
        attackerId: null,
        attackerName: 'ENEMY',
        sourcePos: [sourcePos.x, sourcePos.y, sourcePos.z],
        isHead: false
      });
    },

    onHostEnemyProjectile(start, target, damage, color, speed) {
      this.sendToAll({
        type: 'fx_enemy_proj',
        start: [start.x, start.y, start.z],
        target: [target.x, target.y, target.z],
        damage,
        color,
        speed
      });
    },

    broadcastMeteorStrike(x, z, radius, damage) {
      this.sendToAll({ type: 'fx_meteor', x, z, radius, damage });
    },

    broadcastAnnouncement(text, bossPhase = null) {
      this.sendToAll({ type: 'announce', text, bossPhase });
    },

    broadcastPickup(x, z) {
      this.sendToAll({ type: 'pickup_spawn', x, z });
    },

    onHostEnemyKilled(enemy, isHeadshot, credits) {
      const shareCredits = Math.round(credits * 0.75);
      this.sendToAll({
        type: 'enemy_killed',
        enemyId: enemy.id,
        name: enemy.name,
        pos: [enemy.group.position.x, enemy.group.position.y + 1.4, enemy.group.position.z],
        color: enemy.color,
        isHeadshot,
        credits: shareCredits
      });
    },

    broadcastCoopWave(announce) {
      this.sendToAll({
        type: 'coop_wave_start',
        wave: game.wave,
        announce
      });
    },

    onHostCoopWaveCleared(waveBonus, clearMsg) {
      // Auto-revive any downed teammates on wave clear
      if (this.localDead) {
        this.respawnLocalAt(SPAWN_POINTS[0]);
      }
      for (const pl of this.players.values()) {
        pl.alive = true;
        pl.readyNext = false;
      }
      this.sendToAll({
        type: 'coop_wave_clear',
        wave: game.wave,
        waveBonus,
        msg: clearMsg,
        timer: game.intermissionTimer
      });
    },

    onPressNextWave() {
      if (this.isHost) {
        if (this.mode === 'event_boss' && this.eventPrepActive) {
          this.spawnEventRaidBoss();
        } else if (this.mode === 'pvp_duel' && this.duelPhase === 'shop') {
          this.startDuelRound(this.duelRound + 1);
        } else if (this.mode === 'coop_wave' && game.intermission) {
          if (game.inShop) closeShop();
          startWave(game.wave + 1);
        }
      } else {
        if (game.inShop) closeShop();
        this.sendToHost({ type: 'ready_next' });
        showAnnouncement('準備完了をホストに通知しました');
      }
    },

    // ==================== MESSAGE HANDLERS ====================
    handleHostMessage(peerId, data) {
      if (!data || !data.type) return;
      if (data.type === 'join') {
        const colorIdx = this.players.size % PLAYER_COLORS.length;
        const rec = this.makePlayerRecord(peerId, (data.name || 'GUEST').slice(0, 14), colorIdx, false);
        this.players.set(peerId, rec);
        this.broadcastLobbyState();
        this.updateLobbyView();
        this.setStatus('mp-lobby-status', `${rec.name} が参加しました！`);
      } else if (data.type === 'state') {
        const pl = this.players.get(peerId);
        if (!pl) return;
        pl.x = data.x;
        pl.y = data.y;
        pl.z = data.z;
        pl.yaw = data.yaw;
        pl.pitch = data.pitch;
        pl.hp = data.hp;
        pl.maxHp = data.maxHp;
        pl.alive = data.alive;
        pl.sliding = data.sliding;
        const entry = this.ensureRemoteAvatar(pl);
        if (entry) {
          entry.targetPos.set(data.x, Math.max(0, data.y - 2.2), data.z);
          entry.targetYaw = data.yaw;
        }
      } else if (data.type === 'pvp_hit') {
        data.attackerId = peerId;
        const attacker = this.players.get(peerId);
        data.attackerName = attacker ? attacker.name : 'PLAYER';
        this.applyAuthoritativePvpHit(data);
      } else if (data.type === 'enemy_hit') {
        const enemy = enemies.find(e => e.id === data.enemyId);
        if (enemy && enemy.hp > 0) {
          const attacker = this.players.get(peerId);
          if (attacker) attacker.damageDealt += data.dmg;
          const pt = new THREE.Vector3(data.point[0], data.point[1], data.point[2]);
          damageEnemy(enemy, data.dmg, data.isHead, pt, true, false, true);
          if (enemy.hp <= 0 && attacker) {
            attacker.kills++;
          }
        }
      } else if (data.type === 'coop_explosion') {
        const center = new THREE.Vector3(data.pos[0], data.pos[1], data.pos[2]);
        const attacker = this.players.get(peerId);
        const snap = [...enemies];
        for (const e of snap) {
          const ePos = e.group.position.clone().add(new THREE.Vector3(0, e.height * 0.5, 0));
          const d = ePos.distanceTo(center);
          if (d <= data.radius) {
            const falloff = 1 - (d / data.radius) * 0.55;
            const dmg = Math.round(data.baseDmg * falloff);
            if (attacker) attacker.damageDealt += dmg;
            damageEnemy(e, dmg, false, ePos, true, false, true);
            if (e.hp <= 0 && attacker) attacker.kills++;
          }
        }
      } else if (data.type === 'player_died') {
        const pl = this.players.get(peerId);
        if (pl) pl.deaths++;
        this.handlePlayerDeathAuthoritative(peerId, data.attackerId, data.attackerName, data.isHead);
      } else if (data.type === 'request_respawn') {
        const pl = this.players.get(peerId);
        if (!pl) return;
        if (this.mode === 'pvp_dm' || this.isCoop()) {
          const sp = this.pickFarthestSpawn(peerId);
          pl.alive = true;
          pl.hp = pl.maxHp;
          pl.x = sp.x; pl.y = 2.2; pl.z = sp.z; pl.yaw = sp.yaw;
          this.sendToPeer(peerId, { type: 'respawn', pos: [sp.x, 2.2, sp.z], yaw: sp.yaw });
        }
      } else if (data.type === 'ready_next') {
        const pl = this.players.get(peerId);
        if (pl) pl.readyNext = true;
        const allGuestsReady = Array.from(this.players.values())
          .filter(p => !p.isHost)
          .every(p => p.readyNext);
        if (allGuestsReady && this.players.size > 1) {
          showAnnouncement('全員準備完了！[N] で即開始できます');
        }
      } else if (data.type === 'fx_tracer') {
        createBulletTracer(
          new THREE.Vector3(...data.start),
          new THREE.Vector3(...data.end),
          data.color
        );
        this.sendToAll(data, peerId);
      } else if (data.type === 'fx_rocket') {
        spawnPlayerRocket(
          new THREE.Vector3(...data.origin),
          new THREE.Vector3(...data.dir),
          { color: data.color, projectileSpeed: data.speed, damage: 0, blastRadius: 0 },
          true
        );
        this.sendToAll(data, peerId);
      } else if (data.type === 'fx_grenade') {
        throwGrenade(new THREE.Vector3(...data.pos), new THREE.Vector3(...data.vel));
        this.sendToAll(data, peerId);
      } else if (data.type === 'fx_explosion') {
        triggerExplosion(new THREE.Vector3(...data.pos), data.radius, 0, data.color, 0, { fromRemote: true });
        this.sendToAll(data, peerId);
      }
    },

    handleGuestMessage(data) {
      if (!data || !data.type) return;
      if (data.type === 'error') {
        this.setStatus('mp-setup-status', data.msg, true);
        this.disconnectAndReset();
      } else if (data.type === 'lobby_state') {
        this.roomCode = data.roomCode;
        this.mode = data.mode;
        const nextIds = new Set();
        data.players.forEach(pl => {
          nextIds.add(pl.id);
          const existing = this.players.get(pl.id);
          if (existing) Object.assign(existing, pl);
          else this.players.set(pl.id, this.makePlayerRecord(pl.id, pl.name, pl.colorIdx, pl.isHost));
        });
        for (const id of Array.from(this.players.keys())) {
          if (!nextIds.has(id)) {
            this.players.delete(id);
            this.removeRemoteAvatar(id);
          }
        }
        this.updateLobbyView();
        this.renderScoreboard();
      } else if (data.type === 'match_start') {
        this.players.clear();
        data.players.forEach(pl => this.players.set(pl.id, { ...pl }));
        const mySpawn = data.assignments[this.localId] || 0;
        this.beginLocalMatch(data.mode, mySpawn);
      } else if (data.type === 'world_state') {
        this.applyWorldStateAsGuest(data);
      } else if (data.type === 'take_damage') {
        const src = data.sourcePos ? new THREE.Vector3(...data.sourcePos) : null;
        takePlayerDamage(data.dmg, src, {
          attackerId: data.attackerId,
          attackerName: data.attackerName,
          isHead: data.isHead
        });
      } else if (data.type === 'bonus_credits') {
        game.credits += data.amount;
        updateTopHUD();
      } else if (data.type === 'player_killed') {
        this.applyScores(data.scores);
        if (data.attackerName) {
          addKillFeed(`${data.attackerName} → ${data.victimName}`, data.isHead, 0, 1);
        } else {
          addKillFeed(`${data.victimName} がダウン`, false, 0, 1);
        }
        this.updateMpBanner();
        this.renderScoreboard();
      } else if (data.type === 'respawn') {
        this.respawnLocalAt({ x: data.pos[0], y: data.pos[1], z: data.pos[2], yaw: data.yaw });
      } else if (data.type === 'duel_round_start') {
        this.duelRound = data.round;
        this.duelPhase = 'fight';
        game.intermission = false;
        document.getElementById('shop-prompt').classList.add('hidden');
        if (game.inShop) closeShop();
        sfx.setBgmIntensity(true);
        const mySp = data.spawns[this.localId] || SPAWN_POINTS[0];
        this.respawnLocalAt(mySp);
        showAnnouncement(data.msg);
        this.updateMpBanner();
      } else if (data.type === 'duel_round_end') {
        this.duelPhase = 'shop';
        this.duelTimer = data.timer;
        game.intermission = true;
        game.intermissionTimer = data.timer;
        sfx.setBgmIntensity(false);
        this.applyScores(data.scores);
        const gain = data.winnerId === this.localId ? data.winCredits : data.loseCredits;
        game.credits += gain;
        updateTopHUD();
        showAnnouncement(data.msg);
        document.getElementById('shop-prompt').classList.remove('hidden');
        this.updateMpBanner();
        this.renderScoreboard();
      } else if (data.type === 'coop_wave_start') {
        game.wave = data.wave;
        game.intermission = false;
        document.getElementById('shop-prompt').classList.add('hidden');
        if (game.inShop) closeShop();
        sfx.setBgmIntensity(true);
        pickups.forEach(pk => removeAndDispose(pk.mesh));
        pickups.length = 0;
        showAnnouncement(data.announce);
        updateTopHUD();
      } else if (data.type === 'coop_wave_clear') {
        game.intermission = true;
        game.intermissionTimer = data.timer;
        game.credits += data.waveBonus;
        if (this.localDead) this.respawnLocalAt(SPAWN_POINTS[1]);
        game.player.weapons.forEach(w => { w.ammo = w.maxAmmo; });
        sfx.setBgmIntensity(false);
        enemyProjectiles.forEach(pr => removeAndDispose(pr.mesh));
        enemyProjectiles.length = 0;
        updateWeaponHUD();
        updateTopHUD();
        showAnnouncement(data.msg);
        document.getElementById('shop-prompt').classList.remove('hidden');
      } else if (data.type === 'event_prep') {
        this.eventPrepActive = true;
        this.eventPrepTimer = data.timer;
        game.intermission = true;
        game.intermissionTimer = data.timer;
        sfx.setBgmIntensity(false);
        document.getElementById('shop-prompt').classList.remove('hidden');
        showAnnouncement(data.msg);
      } else if (data.type === 'event_boss_start') {
        this.eventPrepActive = false;
        game.intermission = false;
        document.getElementById('shop-prompt').classList.add('hidden');
        if (game.inShop) closeShop();
        sfx.setBgmIntensity(true);
        sfx.playExplosion();
        game.shakeIntensity = 0.45;
        showAnnouncement(data.msg);
      } else if (data.type === 'announce') {
        showAnnouncement(data.text);
        if (data.bossPhase) {
          sfx.playExplosion();
          game.shakeIntensity = 0.4;
          const boss = enemies.find(e => e.isRaidBoss);
          if (boss) {
            boss.bossPhase = data.bossPhase;
            const col = data.bossPhase === 3 ? 0xff0044 : 0xff5500;
            boss.shellMat.emissive.setHex(col);
            if (boss.auraRing) boss.auraRing.material.color.setHex(col);
            updateBossHUD();
          }
        }
      } else if (data.type === 'enemy_killed') {
        sfx.playKill();
        spawnHitParticles(new THREE.Vector3(...data.pos), data.color, 22);
        if (data.credits > 0) {
          game.credits += data.credits;
          updateTopHUD();
        }
        addKillFeed(data.name, data.isHeadshot, data.credits, 1);
      } else if (data.type === 'pickup_spawn') {
        spawnHealthPickup(data.x, data.z);
      } else if (data.type === 'fx_tracer') {
        createBulletTracer(new THREE.Vector3(...data.start), new THREE.Vector3(...data.end), data.color);
      } else if (data.type === 'fx_rocket') {
        spawnPlayerRocket(
          new THREE.Vector3(...data.origin),
          new THREE.Vector3(...data.dir),
          { color: data.color, projectileSpeed: data.speed, damage: 0, blastRadius: 0 },
          true
        );
      } else if (data.type === 'fx_grenade') {
        throwGrenade(new THREE.Vector3(...data.pos), new THREE.Vector3(...data.vel));
      } else if (data.type === 'fx_explosion') {
        triggerExplosion(new THREE.Vector3(...data.pos), data.radius, 0, data.color, 0, { fromRemote: true });
      } else if (data.type === 'fx_enemy_proj') {
        spawnEnemyProjectile(
          new THREE.Vector3(...data.start),
          new THREE.Vector3(...data.target),
          data.damage,
          data.color,
          data.speed || 26,
          true
        );
      } else if (data.type === 'fx_meteor') {
        spawnMeteorStrike(data.x, data.z, data.radius, data.damage, true);
      } else if (data.type === 'match_over') {
        this.applyScores(data.scores);
        this.showVictoryScreen(data.victory, data.title, data.subtitle, data.scores);
      }
    },

    applyWorldStateAsGuest(data) {
      // Update remote players
      for (const sp of data.players) {
        if (sp.id === this.localId) continue;
        let pl = this.players.get(sp.id);
        if (!pl) {
          pl = this.makePlayerRecord(sp.id, sp.name || 'PLAYER', sp.c || 0, false);
          this.players.set(sp.id, pl);
        }
        pl.x = sp.x;
        pl.y = sp.y;
        pl.z = sp.z;
        pl.yaw = sp.yaw;
        pl.hp = sp.hp;
        pl.maxHp = sp.maxHp;
        pl.alive = sp.alive;
        pl.kills = sp.k;
        pl.deaths = sp.d;
        pl.roundsWon = sp.r;
        const entry = this.ensureRemoteAvatar(pl);
        if (entry) {
          entry.targetPos.set(sp.x, Math.max(0, sp.y - 2.2), sp.z);
          entry.targetYaw = sp.yaw;
        }
      }

      // Sync Co-op / Raid Boss enemies from Host snapshot
      if (this.isCoop() && Array.isArray(data.enemies)) {
        const seenIds = new Set();
        for (const se of data.enemies) {
          seenIds.add(se.id);
          let e = enemies.find(item => item.id === se.id);
          if (!e) {
            e = spawnEnemy(se.t, !!se.el, { id: se.id, maxHp: se.mhp, hp: se.hp, x: se.x, y: se.y, z: se.z });
          }
          e.hp = se.hp;
          e.maxHp = se.mhp;
          e.bossPhase = se.ph || 1;
          const ratio = Math.max(0.001, e.hp / Math.max(1, e.maxHp));
          e.hpFg.scale.x = ratio;
          e.hpFg.position.x = -(1 - ratio) * (e.hpBarWidth * 0.5);
          if (e.chargeMesh) {
            e.chargeMesh.visible = !!se.ch;
          }
          this.syncedEnemyTargets.set(se.id, { x: se.x, y: se.y, z: se.z, yaw: se.yaw });
        }
        for (let i = enemies.length - 1; i >= 0; i--) {
          if (!seenIds.has(enemies[i].id)) {
            this.syncedEnemyTargets.delete(enemies[i].id);
            removeAndDispose(enemies[i].group);
            enemies.splice(i, 1);
          }
        }
        game.enemiesRemainingToSpawn = data.rem || 0;
        updateTopHUD();
        updateBossHUD();
      }
    },

    serializeScores() {
      return Array.from(this.players.values()).map(pl => ({
        id: pl.id,
        name: pl.name,
        colorIdx: pl.colorIdx,
        kills: pl.kills,
        deaths: pl.deaths,
        roundsWon: pl.roundsWon,
        damageDealt: pl.damageDealt,
        alive: pl.alive
      }));
    },

    applyScores(scores) {
      if (!Array.isArray(scores)) return;
      scores.forEach(sc => {
        const pl = this.players.get(sc.id);
        if (pl) Object.assign(pl, sc);
      });
    },

    // ==================== PER-FRAME UPDATE ====================
    update(dt) {
      if (!this.active || !game.running || game.gameOver) return;

      // Sync own record
      const me = this.players.get(this.localId);
      if (me) {
        me.x = game.player.pos.x;
        me.y = game.player.pos.y;
        me.z = game.player.pos.z;
        me.yaw = game.player.yaw;
        me.pitch = game.player.pitch;
        me.hp = game.player.hp;
        me.maxHp = game.player.maxHp;
        me.alive = !this.localDead;
        me.sliding = game.player.isSliding;
      }

      // Respawn timer & spectator orbit when dead
      if (this.localDead) {
        this.spectateAngle += dt * 0.35;
        camera.position.set(Math.cos(this.spectateAngle) * 28, 18, Math.sin(this.spectateAngle) * 28);
        camera.lookAt(0, 2.5, 0);

        if (this.respawnTimer > 0) {
          this.respawnTimer = Math.max(0, this.respawnTimer - dt);
          document.getElementById('respawn-sub').textContent = this.mode === 'pvp_dm'
            ? `リスポーンまで ${this.respawnTimer.toFixed(1)}s...`
            : `味方が生存中… ${this.respawnTimer.toFixed(1)}s 後に自動復活`;
          if (this.respawnTimer <= 0) {
            if (this.isHost) {
              const sp = this.pickFarthestSpawn(this.localId);
              this.respawnLocalAt(sp);
            } else {
              this.sendToHost({ type: 'request_respawn' });
              this.respawnTimer = 0.6; // retry guard if packet delayed
            }
          }
        }
      }

      // Smoothly interpolate remote player avatars
      const lerpFactor = Math.min(1, dt * 16);
      for (const [id, entry] of this.remoteAvatars.entries()) {
        const pl = this.players.get(id);
        if (!pl) continue;
        entry.avatar.group.visible = !!pl.alive;
        if (!pl.alive) continue;
        entry.avatar.group.position.lerp(entry.targetPos, lerpFactor);
        // Shortest-angle yaw lerp
        let diff = entry.targetYaw - entry.avatar.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        entry.avatar.group.rotation.y += diff * lerpFactor;
        if (entry.lastHp !== pl.hp || entry.lastMaxHp !== pl.maxHp) {
          entry.lastHp = pl.hp;
          entry.lastMaxHp = pl.maxHp;
          entry.avatar.redrawPlate(pl.hp, pl.maxHp, this.isCoop());
        }
      }

      // Guest: smoothly interpolate synced Co-op/Boss enemies
      if (this.isGuest() && this.isCoop()) {
        for (const e of enemies) {
          const tgt = this.syncedEnemyTargets.get(e.id);
          if (tgt) {
            e.group.position.x += (tgt.x - e.group.position.x) * lerpFactor;
            e.group.position.y += (tgt.y - e.group.position.y) * lerpFactor;
            e.group.position.z += (tgt.z - e.group.position.z) * lerpFactor;
            e.group.rotation.y = tgt.yaw;
          }
          e.hpBg.lookAt(camera.position);
          if (e.auraRing) e.auraRing.rotation.z += dt * (1.2 + ((e.bossPhase || 1) - 1) * 1.1);
        }
      }

      // Host mode timers
      if (this.isHost) {
        if (this.mode === 'pvp_dm') {
          this.dmPickupTimer -= dt;
          if (this.dmPickupTimer <= 0 && pickups.length < 3) {
            this.dmPickupTimer = 14.0;
            const spots = [[0, 0], [22, 22], [-22, -22], [22, -22], [-22, 22]];
            const [px, pz] = spots[Math.floor(Math.random() * spots.length)];
            spawnHealthPickup(px, pz);
            this.broadcastPickup(px, pz);
          }
        } else if (this.mode === 'pvp_duel' && this.duelPhase === 'shop') {
          this.duelTimer -= dt;
          game.intermissionTimer = this.duelTimer;
          const txt = `NEXT ROUND IN: ${Math.max(0, this.duelTimer).toFixed(1)}s`;
          if (txt !== hudCache.intermissionText) {
            hudCache.intermissionText = txt;
            HUD.intermissionTimer.textContent = txt;
          }
          if (this.duelTimer <= 0) {
            this.startDuelRound(this.duelRound + 1);
          }
        } else if (this.mode === 'event_boss' && this.eventPrepActive) {
          this.eventPrepTimer -= dt;
          game.intermissionTimer = this.eventPrepTimer;
          const txt = `BOSS ARRIVAL IN: ${Math.max(0, this.eventPrepTimer).toFixed(1)}s`;
          if (txt !== hudCache.intermissionText) {
            hudCache.intermissionText = txt;
            HUD.intermissionTimer.textContent = txt;
          }
          if (this.eventPrepTimer <= 0) {
            this.spawnEventRaidBoss();
          }
        }
      } else if (game.intermission && game.intermissionTimer > 0) {
        game.intermissionTimer = Math.max(0, game.intermissionTimer - dt);
        const label = this.mode === 'event_boss' ? 'BOSS ARRIVAL IN' : (this.mode === 'pvp_duel' ? 'NEXT ROUND IN' : 'NEXT WAVE IN');
        const txt = `${label}: ${game.intermissionTimer.toFixed(1)}s`;
        if (txt !== hudCache.intermissionText) {
          hudCache.intermissionText = txt;
          HUD.intermissionTimer.textContent = txt;
        }
      }

      // 20Hz Network State Sync
      this.syncTimer -= dt;
      if (this.syncTimer <= 0) {
        this.syncTimer = SYNC_INTERVAL;
        if (this.isHost && !this.soloEvent) {
          const playersSnap = Array.from(this.players.values()).map(pl => ({
            id: pl.id,
            name: pl.name,
            c: pl.colorIdx,
            x: +pl.x.toFixed(2),
            y: +pl.y.toFixed(2),
            z: +pl.z.toFixed(2),
            yaw: +pl.yaw.toFixed(3),
            hp: Math.ceil(pl.hp),
            maxHp: pl.maxHp,
            alive: pl.alive,
            k: pl.kills,
            d: pl.deaths,
            r: pl.roundsWon
          }));
          const payload = { type: 'world_state', players: playersSnap };
          if (this.isCoop()) {
            payload.rem = game.enemiesRemainingToSpawn;
            payload.enemies = enemies.map(e => ({
              id: e.id,
              t: e.typeKey,
              el: e.isElite ? 1 : 0,
              x: +e.group.position.x.toFixed(2),
              y: +e.group.position.y.toFixed(2),
              z: +e.group.position.z.toFixed(2),
              yaw: +e.group.rotation.y.toFixed(2),
              hp: Math.max(0, Math.ceil(e.hp)),
              mhp: e.maxHp,
              ph: e.bossPhase || 1,
              ch: e.chargeTimer > 0 ? 1 : 0
            }));
          }
          this.sendToAll(payload);
        } else if (!this.isHost) {
          this.sendToHost({
            type: 'state',
            x: +game.player.pos.x.toFixed(2),
            y: +game.player.pos.y.toFixed(2),
            z: +game.player.pos.z.toFixed(2),
            yaw: +game.player.yaw.toFixed(3),
            pitch: +game.player.pitch.toFixed(3),
            hp: Math.ceil(game.player.hp),
            maxHp: game.player.maxHp,
            alive: !this.localDead,
            sliding: game.player.isSliding
          });
        }
      }
    },

    drawMinimapPlayers(ctx, cx, cy, scale, cosYaw, sinYaw) {
      const p = game.player;
      for (const [id, entry] of this.remoteAvatars.entries()) {
        const pl = this.players.get(id);
        if (!pl || !pl.alive) continue;
        const ap = entry.avatar.group.position;
        const dx = ap.x - p.pos.x;
        const dz = ap.z - p.pos.z;
        const rx = cx + (dx * cosYaw - dz * sinYaw) * scale;
        const rz = cy + (dx * sinYaw + dz * cosYaw) * scale;
        const dist = Math.hypot(rx - cx, rz - cy);
        const clampedX = dist > cx - 6 ? cx + ((rx - cx) / dist) * (cx - 6) : rx;
        const clampedY = dist > cy - 6 ? cy + ((rz - cy) / dist) * (cy - 6) : rz;
        ctx.fillStyle = this.isCoop() ? '#00ffaa' : '#ff0066';
        ctx.beginPath();
        ctx.arc(clampedX, clampedY, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    },

    updateMpBanner() {
      const modeEl = document.getElementById('mp-banner-mode');
      const scoreEl = document.getElementById('mp-banner-score');
      modeEl.textContent = MODE_LABELS[this.mode] || 'MULTIPLAYER';
      const me = this.players.get(this.localId);
      if (this.mode === 'pvp_dm') {
        const topKills = Math.max(0, ...Array.from(this.players.values()).map(p => p.kills));
        scoreEl.textContent = `自分 ${me ? me.kills : 0} / トップ ${topKills} (目標 ${DM_TARGET_KILLS})`;
      } else if (this.mode === 'pvp_duel') {
        scoreEl.textContent = `ROUND ${this.duelRound} // 勝利数 ${me ? me.roundsWon : 0} / ${DUEL_TARGET_ROUNDS}`;
      } else if (this.mode === 'coop_wave') {
        const aliveCnt = Array.from(this.players.values()).filter(p => p.alive).length;
        scoreEl.textContent = `生存 ${aliveCnt} / ${this.players.size} 人`;
      } else {
        const aliveCnt = Array.from(this.players.values()).filter(p => p.alive).length;
        scoreEl.textContent = this.soloEvent ? 'SOLO EVENT RAID' : `レイド隊 生存 ${aliveCnt} / ${this.players.size}`;
      }
    },

    setScoreboardVisible(visible) {
      const el = document.getElementById('scoreboard-overlay');
      el.classList.toggle('hidden', !visible);
      if (visible) this.renderScoreboard();
    },

    renderScoreboard() {
      document.getElementById('scoreboard-title').textContent = MODE_LABELS[this.mode] || 'SCOREBOARD';
      document.getElementById('scoreboard-room').textContent = `ROOM: ${this.roomCode}`;
      this.renderScoreboardRows(document.getElementById('scoreboard-rows'), this.serializeScores());
    },

    renderScoreboardRows(container, scores) {
      if (!container) return;
      const sorted = [...scores].sort((a, b) => {
        if (this.mode === 'pvp_duel') return (b.roundsWon - a.roundsWon) || (b.kills - a.kills);
        if (this.mode === 'event_boss') return (b.damageDealt - a.damageDealt) || (b.kills - a.kills);
        return (b.kills - a.kills) || (a.deaths - b.deaths);
      });

      const col3 = this.mode === 'pvp_duel' ? 'ROUNDS' : (this.mode === 'event_boss' ? 'DAMAGE' : 'KILLS');
      const col4 = this.mode === 'pvp_duel' ? 'KILLS' : 'DEATHS';
      let html = `
        <div class="sb-row sb-header">
          <span>#</span><span>PLAYER</span><span class="sb-num">${col3}</span><span class="sb-num">${col4}</span><span class="sb-num">STATE</span>
        </div>
      `;
      sorted.forEach((pl, i) => {
        const color = PLAYER_COLORS[(pl.colorIdx || 0) % PLAYER_COLORS.length];
        const v3 = this.mode === 'pvp_duel' ? pl.roundsWon : (this.mode === 'event_boss' ? pl.damageDealt.toLocaleString() : pl.kills);
        const v4 = this.mode === 'pvp_duel' ? pl.kills : pl.deaths;
        html += `
          <div class="sb-row ${pl.id === this.localId ? 'is-me' : ''}">
            <span>#${i + 1}</span>
            <span class="sb-name"><span class="sb-dot" style="background:${color.css}"></span>${this.escapeHtml(pl.name)}</span>
            <span class="sb-num">${v3}</span>
            <span class="sb-num">${v4}</span>
            <span class="sb-num" style="color:${pl.alive ? '#00ff88' : '#ff5577'}">${pl.alive ? 'ALIVE' : 'DOWN'}</span>
          </div>
        `;
      });
      container.innerHTML = html;
    },

    returnToLobbyAfterMatch() {
      document.getElementById('victory-overlay').classList.add('hidden');
      document.getElementById('hud').classList.add('hidden');
      clearArenaObjects();
      clearTransientUI();
      this.clearAllRemoteAvatars();
      this.active = false;
      this.localDead = false;
      if (this.soloEvent) {
        this.startSoloEventBoss();
        return;
      }
      this.openLobbyModal();
      this.updateLobbyView();
    },

    disconnectAndReset() {
      this.active = false;
      this.inLobby = false;
      this.soloEvent = false;
      this.localDead = false;
      this.respawnTimer = 0;
      this.clearAllRemoteAvatars();
      this.syncedEnemyTargets.clear();
      this.players.clear();
      for (const conn of this.connections.values()) {
        try { conn.close(); } catch (e) {}
      }
      this.connections.clear();
      if (this.hostConn) {
        try { this.hostConn.close(); } catch (e) {}
        this.hostConn = null;
      }
      if (this.peer) {
        try { this.peer.destroy(); } catch (e) {}
        this.peer = null;
      }
      document.getElementById('mp-banner').classList.add('hidden');
      document.getElementById('respawn-overlay').classList.add('hidden');
      document.getElementById('scoreboard-overlay').classList.add('hidden');
    }
  };

  // ==================== WIRE UP LOBBY & VICTORY EVENTS ====================
  document.getElementById('multi-btn').addEventListener('click', (e) => {
    e.currentTarget.blur();
    mp.openLobbyModal();
  });

  document.getElementById('multi-close-btn').addEventListener('click', (e) => {
    e.currentTarget.blur();
    mp.closeLobbyModal();
  });

  document.querySelectorAll('#mp-mode-grid .mp-mode-card').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('#mp-mode-grid .mp-mode-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      mp.mode = card.dataset.mode;
    });
  });

  document.querySelectorAll('#mp-setup-view [data-goto]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      mp.showSetupStep(btn.dataset.goto);
    });
  });

  document.getElementById('mp-create-btn').addEventListener('click', () => mp.createRoom());
  document.getElementById('mp-join-btn').addEventListener('click', () => mp.joinRoom());
  document.getElementById('mp-solo-event-btn').addEventListener('click', () => mp.startSoloEventBoss());

  document.getElementById('mp-join-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') mp.joinRoom();
  });

  document.getElementById('mp-copy-code-btn').addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (navigator.clipboard && mp.roomCode) {
      navigator.clipboard.writeText(mp.roomCode).then(() => {
        mp.setStatus('mp-lobby-status', `ルームコード「${mp.roomCode}」をコピーしました！`);
      }).catch(() => {});
    }
  });

  document.getElementById('mp-lobby-mode-select').addEventListener('change', (e) => {
    if (!mp.isHost) return;
    mp.mode = e.target.value;
    mp.broadcastLobbyState();
    mp.updateLobbyView();
  });

  document.getElementById('mp-leave-btn').addEventListener('click', () => {
    mp.disconnectAndReset();
    mp.showSetupStep('choose');
    mp.updateLobbyView();
    mp.setStatus('mp-setup-status', 'ルームを退出しました。');
  });

  document.getElementById('mp-start-match-btn').addEventListener('click', () => {
    mp.startMatchAsHost();
  });

  document.getElementById('victory-lobby-btn').addEventListener('click', () => {
    mp.returnToLobbyAfterMatch();
  });

  document.getElementById('victory-title-btn').addEventListener('click', () => {
    quitToTitle();
  });

  window.mp = mp;
})();
