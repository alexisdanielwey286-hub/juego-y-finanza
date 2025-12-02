<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Dona Invasora: Galaga Multijugador</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <!-- Importaciones de Firebase -->
    <script type="module">
        import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
        import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
        import { getFirestore, doc, getDoc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
        import { setLogLevel } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
        
        // Importación de Tone.js para el audio
        import * as Tone from "https://cdn.jsdelivr.net/npm/tone@14.9.15/build/Tone.js";

        // Establecer el nivel de registro para Firebase/Firestore
        setLogLevel('Debug');

        // Variables globales de Canvas (se proporcionan en tiempo de ejecución)
        const appId = typeof __app_id !== 'undefined' ? __app_id : 'donut-invader-default';
        const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};
        const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

        let app, db, auth;
        let userId = 'anon'; // Default user ID
        let isAuthReady = false;

        // --- GAME CONSTANTS ---
        const CANVAS_WIDTH = 800;
        const CANVAS_HEIGHT = 600;
        const PLAYER_SIZE = 20;
        const BULLET_SPEED = 7;
        const BULLET_RADIUS = 3;
        const ENEMY_SIZE = 15;
        const ENEMY_SPEED_BASE = 0.5;
        const ENEMY_SPAWN_INTERVAL = 1000; // ms

        // --- GAME STATE ---
        let gameState = {
            isRunning: false,
            isPaused: false,
            highScore: 0,
            startTime: null,
            elapsedTime: 0,
            lastEnemySpawn: 0,
            enemySpeed: ENEMY_SPEED_BASE,
            score: 0,
            difficultyMultiplier: 1.0,
        };

        let players = [
            {
                id: 1,
                x: CANVAS_WIDTH / 3,
                y: CANVAS_HEIGHT - 50,
                color: '#34D399', // Emerald 400
                health: 100,
                score: 0,
                lastShot: 0,
                canShoot: true,
                controls: { up: 'w', down: 's', left: 'a', right: 'd', fire: ' ' }
            },
            {
                id: 2,
                x: CANVAS_WIDTH * 2 / 3,
                y: CANVAS_HEIGHT - 50,
                color: '#60A5FA', // Blue 400
                health: 100,
                score: 0,
                lastShot: 0,
                canShoot: true,
                controls: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', fire: 'Enter' }
            }
        ];

        let bullets = [];
        let enemies = [];
        let keys = {};
        let animationFrameId;
        let canvas, ctx;

        // --- FIREBASE SETUP ---
        async function initFirebase() {
            if (Object.keys(firebaseConfig).length === 0) {
                console.error("Firebase configuration is missing.");
                // Fallback: Proceed without persistence.
                isAuthReady = true;
                return;
            }
            
            app = initializeApp(firebaseConfig);
            db = getFirestore(app);
            auth = getAuth(app);

            // Auth Sign-In
            try {
                if (initialAuthToken) {
                    await signInWithCustomToken(auth, initialAuthToken);
                } else {
                    await signInAnonymously(auth);
                }
            } catch (error) {
                console.error("Firebase Auth failed:", error);
            }

            // Auth State Listener
            onAuthStateChanged(auth, (user) => {
                if (user) {
                    userId = user.uid;
                } else {
                    userId = crypto.randomUUID(); // Fallback UUID
                }
                isAuthReady = true;
                console.log("Auth Ready. User ID:", userId);
                getHighScore(); // Fetch high score once authenticated
                document.getElementById('user-id-display').textContent = userId;
            });
        }

        function getHighScorePath() {
            return `artifacts/${appId}/public/data/arcadeScores/highScoreRecord`;
        }

        // Fetch high score and set up listener
        function getHighScore() {
            if (!db || !isAuthReady) return;
            const docRef = doc(db, getHighScorePath());
            
            onSnapshot(docRef, (docSnap) => {
                if (docSnap.exists()) {
                    gameState.highScore = docSnap.data().score || 0;
                } else {
                    gameState.highScore = 0;
                }
                updateUI();
            }, (error) => {
                console.error("Error setting up high score listener:", error);
            });
        }

        // Save high score
        async function saveHighScore(newScore) {
            if (!db || !isAuthReady) return;
            if (newScore <= gameState.highScore) return;

            const docRef = doc(db, getHighScorePath());
            
            try {
                // Use setDoc with merge to ensure we only update the score field
                await setDoc(docRef, { score: newScore, userId: userId, lastUpdated: new Date() }, { merge: true });
                console.log("High score saved successfully:", newScore);
            } catch (error) {
                console.error("Error saving high score:", error);
            }
        }

        // --- AUDIO SETUP (Tone.js) ---
        let bgm, shootSynth, hitSynth;

        function setupAudio() {
            try {
                // Background Music (Simple Looped Synth Pattern)
                const synth = new Tone.PolySynth(Tone.Synth, {
                    oscillator: { type: "square" },
                    envelope: { attack: 0.005, decay: 0.1, sustain: 0.3, release: 1 }
                }).toDestination();

                const loop = new Tone.Loop(time => {
                    synth.triggerAttackRelease(["C4", "E4", "G4", "C5"], "8n", time);
                }, "1n");
                
                // Keep the loop reference but don't start it yet
                bgm = loop;

                // Shoot Sound Effect (Noise)
                shootSynth = new Tone.NoiseSynth({
                    volume: -10,
                    noise: { type: "white" },
                    envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.05 }
                }).toDestination();

                // Hit Sound Effect (Metallic/Explosion)
                hitSynth = new Tone.MetalSynth({
                    frequency: 200,
                    envelope: { attack: 0.001, decay: 0.2, release: 0.1 },
                    harmonicity: 5.1,
                    modulationIndex: 32,
                    octaves: 1,
                    volume: -8
                }).toDestination();
                
            } catch (e) {
                console.warn("Audio initialization failed. Tone.js might be restricted until user interaction.", e);
            }
        }
        
        async function startBGM() {
            if (bgm && gameState.isRunning && !gameState.isPaused) {
                 await Tone.start();
                 if (bgm.state !== 'started') {
                    bgm.start(0);
                 }
            }
        }
        
        function stopBGM() {
             if (bgm) {
                bgm.stop();
             }
        }
        
        function playSound(type) {
             try {
                if (Tone.context.state !== 'running') return; // Only play if audio context is active
                if (type === 'shoot' && shootSynth) {
                    shootSynth.triggerAttack();
                } else if (type === 'hit' && hitSynth) {
                    hitSynth.triggerAttackRelease(0.1);
                }
             } catch(e) {
                 // Suppress console errors from sound attempts if context is not running
             }
        }

        // --- DRAWING FUNCTIONS ---
        function drawPlayer(player) {
            ctx.fillStyle = player.color;
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 2;

            // Draw the donut (outer circle)
            ctx.beginPath();
            ctx.arc(player.x, player.y, PLAYER_SIZE, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            // Cut the hole (inner circle)
            ctx.globalCompositeOperation = 'destination-out';
            ctx.beginPath();
            ctx.arc(player.x, player.y, PLAYER_SIZE / 2.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalCompositeOperation = 'source-over'; // Reset blending mode
            
            // Draw eye/cockpit (small dot)
            ctx.fillStyle = '#FFFFFF';
            ctx.beginPath();
            ctx.arc(player.x, player.y, PLAYER_SIZE / 6, 0, Math.PI * 2);
            ctx.fill();
        }

        function drawEnemy(enemy) {
            // Alien-like simple shape
            ctx.fillStyle = enemy.color;
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 1;
            
            ctx.beginPath();
            ctx.moveTo(enemy.x, enemy.y - ENEMY_SIZE); // Top tip
            ctx.lineTo(enemy.x + ENEMY_SIZE, enemy.y + ENEMY_SIZE / 2); // Bottom right
            ctx.lineTo(enemy.x - ENEMY_SIZE, enemy.y + ENEMY_SIZE / 2); // Bottom left
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            // Health bar
            const barWidth = ENEMY_SIZE * 2;
            const barHeight = 3;
            const healthRatio = enemy.health / 5; // Enemies have max 5 health
            
            ctx.fillStyle = '#FF0000'; // Red background
            ctx.fillRect(enemy.x - barWidth / 2, enemy.y - ENEMY_SIZE - 5, barWidth, barHeight);
            
            ctx.fillStyle = '#00FF00'; // Green health
            ctx.fillRect(enemy.x - barWidth / 2, enemy.y - ENEMY_SIZE - 5, barWidth * healthRatio, barHeight);
        }

        function drawBullet(bullet) {
            ctx.fillStyle = bullet.color;
            ctx.beginPath();
            ctx.arc(bullet.x, bullet.y, BULLET_RADIUS, 0, Math.PI * 2);
            ctx.fill();
        }
        
        function drawHealthBar(player) {
            const barWidth = 80;
            const barHeight = 10;
            const healthRatio = player.health / 100;
            
            ctx.fillStyle = '#000000';
            ctx.fillRect(player.x - barWidth / 2 - 1, player.y + PLAYER_SIZE + 5, barWidth + 2, barHeight + 2);

            ctx.fillStyle = '#FF0000'; // Red background
            ctx.fillRect(player.x - barWidth / 2, player.y + PLAYER_SIZE + 6, barWidth, barHeight);
            
            ctx.fillStyle = healthRatio > 0.5 ? '#00FF00' : (healthRatio > 0.2 ? '#FFFF00' : '#FF0000'); // Green, Yellow, Red
            ctx.fillRect(player.x - barWidth / 2, player.y + PLAYER_SIZE + 6, barWidth * healthRatio, barHeight);

            // Display remaining health number
            ctx.fillStyle = '#FFFFFF';
            ctx.font = '8px Arial';
            ctx.textAlign = 'center';
            ctx.fillText(player.health.toString(), player.x, player.y + PLAYER_SIZE + 15);
        }

        // --- GAME LOGIC ---
        function resetGame() {
            players.forEach(p => {
                p.health = 100;
                p.score = 0;
                p.x = p.id === 1 ? CANVAS_WIDTH / 3 : CANVAS_WIDTH * 2 / 3;
                p.y = CANVAS_HEIGHT - 50;
            });
            bullets = [];
            enemies = [];
            gameState.score = 0;
            gameState.startTime = Date.now();
            gameState.elapsedTime = 0;
            gameState.enemySpeed = ENEMY_SPEED_BASE;
            gameState.difficultyMultiplier = 1.0;
        }

        function startGame() {
            if (gameState.isRunning) {
                // Already running, maybe it's a restart
                stopGame();
            }
            resetGame();
            gameState.isRunning = true;
            gameState.isPaused = false;
            document.getElementById('start-button').textContent = 'Reiniciar';
            document.getElementById('pause-button').textContent = 'Pausa';
            startBGM();
            gameLoop(0);
        }

        function stopGame() {
            gameState.isRunning = false;
            stopBGM();
            if (animationFrameId) {
                cancelAnimationFrame(animationFrameId);
            }
        }
        
        function togglePause() {
            if (!gameState.isRunning) return;
            gameState.isPaused = !gameState.isPaused;
            document.getElementById('pause-button').textContent = gameState.isPaused ? 'Reanudar' : 'Pausa';
            if (gameState.isPaused) {
                stopBGM();
            } else {
                startBGM();
                gameLoop(0); // Resume the loop
            }
        }
        
        function updateDifficulty() {
            const level = Math.floor(gameState.elapsedTime / 60000); // Level up every 60 seconds
            gameState.difficultyMultiplier = 1.0 + (level * 0.2); // +20% speed per minute
            gameState.enemySpeed = ENEMY_SPEED_BASE * gameState.difficultyMultiplier;
        }

        function updatePlayers() {
            const speed = 4;
            players.forEach(player => {
                const controls = player.controls;
                const newX = player.x + (keys[controls.right] ? speed : 0) - (keys[controls.left] ? speed : 0);
                const newY = player.y + (keys[controls.down] ? speed : 0) - (keys[controls.up] ? speed : 0);

                // Boundary check
                player.x = Math.max(PLAYER_SIZE, Math.min(CANVAS_WIDTH - PLAYER_SIZE, newX));
                player.y = Math.max(CANVAS_HEIGHT / 2 + PLAYER_SIZE, Math.min(CANVAS_HEIGHT - PLAYER_SIZE, newY)); // Keep players in the bottom half

                // Shooting
                if (keys[controls.fire] && Date.now() - player.lastShot > 150) {
                    bullets.push({
                        x: player.x,
                        y: player.y - PLAYER_SIZE,
                        color: player.color,
                        ownerId: player.id
                    });
                    player.lastShot = Date.now();
                    playSound('shoot');
                }
            });
        }

        function spawnEnemies(timestamp) {
            if (timestamp - gameState.lastEnemySpawn > ENEMY_SPAWN_INTERVAL / gameState.difficultyMultiplier) {
                const x = Math.random() * (CANVAS_WIDTH - ENEMY_SIZE * 2) + ENEMY_SIZE;
                const health = Math.ceil(Math.random() * 5); // 1 to 5 health
                const color = health >= 5 ? '#FF0000' : (health >= 3 ? '#FFB300' : '#4CAF50'); // Red, Orange, Green
                enemies.push({ x: x, y: 0, health: health, color: color, originalHealth: health });
                gameState.lastEnemySpawn = timestamp;
            }
        }

        function update() {
            if (!gameState.isRunning || gameState.isPaused) return;

            // Update Time and Difficulty
            gameState.elapsedTime = Date.now() - gameState.startTime;
            updateDifficulty();

            // 1. Update Players
            updatePlayers();

            // 2. Update Bullets
            bullets = bullets.filter(bullet => {
                bullet.y -= BULLET_SPEED;
                return bullet.y > 0; // Keep on screen
            });

            // 3. Update Enemies
            enemies.forEach(enemy => {
                enemy.y += gameState.enemySpeed;
            });

            // Remove enemies that passed the bottom
            const initialEnemyCount = enemies.length;
            enemies = enemies.filter(enemy => enemy.y < CANVAS_HEIGHT + ENEMY_SIZE);
            const lostEnemies = initialEnemyCount - enemies.length;
            
            // Damage players if enemies escape
            if (lostEnemies > 0) {
                players.forEach(p => {
                    p.health = Math.max(0, p.health - (10 * lostEnemies)); // Lose 10 health per escaped enemy
                });
            }

            // 4. Collision Detection (Bullet-Enemy)
            bullets = bullets.filter(bullet => {
                for (let i = 0; i < enemies.length; i++) {
                    const enemy = enemies[i];
                    const distSq = (bullet.x - enemy.x) ** 2 + (bullet.y - enemy.y) ** 2;
                    if (distSq < (ENEMY_SIZE + BULLET_RADIUS) ** 2) {
                        enemy.health -= 1;
                        playSound('hit');
                        if (enemy.health <= 0) {
                            const owningPlayer = players.find(p => p.id === bullet.ownerId);
                            if (owningPlayer) {
                                owningPlayer.score += enemy.originalHealth * 10; // Score based on original health
                                gameState.score += enemy.originalHealth * 10;
                                saveHighScore(gameState.score); // Attempt to save new high score
                            }
                            enemies.splice(i, 1);
                        }
                        return false; // Remove bullet
                    }
                }
                return true; // Keep bullet
            });

            // 5. Collision Detection (Player-Enemy)
            players.forEach(player => {
                enemies.forEach((enemy, index) => {
                    const distSq = (player.x - enemy.x) ** 2 + (player.y - enemy.y) ** 2;
                    if (distSq < (PLAYER_SIZE + ENEMY_SIZE) ** 2) {
                        player.health -= 25; // Massive damage
                        playSound('hit');
                        enemies.splice(index, 1); // Enemy removed upon collision
                    }
                });
            });

            // 6. Check Game Over
            const allDead = players.every(p => p.health <= 0);
            if (allDead) {
                stopGame();
                showGameOver();
            }
            
            updateUI();
        }

        function draw() {
            // Clear canvas
            ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
            
            // Draw Enemies
            enemies.forEach(drawEnemy);

            // Draw Bullets
            bullets.forEach(drawBullet);

            // Draw Players and Health Bars
            players.forEach(player => {
                if (player.health > 0) {
                    drawPlayer(player);
                    drawHealthBar(player);
                }
            });
            
            // Draw Game Over message
            if (!gameState.isRunning && players.some(p => p.health <= 0)) {
                drawGameOverMessage();
            }
        }

        function drawGameOverMessage() {
             ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
             ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

             ctx.fillStyle = '#FFD700'; // Gold
             ctx.font = '48px "Press Start 2P", monospace';
             ctx.textAlign = 'center';
             ctx.fillText('¡JUEGO TERMINADO!', CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2 - 40);
             
             ctx.fillStyle = '#FFFFFF';
             ctx.font = '24px "Press Start 2P", monospace';
             ctx.fillText(`Puntuación Final: ${gameState.score}`, CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2 + 20);
             ctx.fillText('Presiona Reiniciar para jugar de nuevo', CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2 + 60);
        }

        function updateUI() {
            // Update Scoreboard
            const minutes = Math.floor(gameState.elapsedTime / 60000);
            const seconds = Math.floor((gameState.elapsedTime % 60000) / 1000).toString().padStart(2, '0');
            
            document.getElementById('score-display').textContent = gameState.score;
            document.getElementById('high-score-display').textContent = gameState.highScore;
            document.getElementById('time-display').textContent = `${minutes}:${seconds}`;

            // Update Player Status
            document.getElementById('p1-status').textContent = players[0].health > 0 ? 'LISTO' : 'DESTRUIDO';
            document.getElementById('p2-status').textContent = players[1].health > 0 ? 'LISTO' : 'DESTRUIDO';
            document.getElementById('p1-score').textContent = players[0].score;
            document.getElementById('p2-score').textContent = players[1].score;
            
            // Set Player Status Colors
            document.getElementById('p1-status').classList.toggle('text-red-500', players[0].health <= 0);
            document.getElementById('p1-status').classList.toggle('text-green-500', players[0].health > 0);
            document.getElementById('p2-status').classList.toggle('text-red-500', players[1].health <= 0);
            document.getElementById('p2-status').classList.toggle('text-green-500', players[1].health > 0);
        }
        
        function gameLoop(timestamp) {
            if (!gameState.isRunning || gameState.isPaused) return;

            spawnEnemies(timestamp);
            update();
            draw();
            animationFrameId = requestAnimationFrame(gameLoop);
        }

        // --- INIT & EVENT LISTENERS ---
        window.onload = function() {
            canvas = document.getElementById('game-canvas');
            ctx = canvas.getContext('2d');
            canvas.width = CANVAS_WIDTH;
            canvas.height = CANVAS_HEIGHT;

            // Set up arcade font
            const style = document.createElement('style');
            style.innerHTML = `@font-face {
                font-family: 'Press Start 2P';
                src: url('https://fonts.gstatic.com/s/pressstart2p/v15/R70EjO_KFzNqVw1bn5jWl_gDdEaP_D2bC3T2E3w.woff2') format('woff2');
                font-weight: 400;
                font-style: normal;
            }`;
            document.head.appendChild(style);

            initFirebase();
            setupAudio();
            updateUI();
            
            document.getElementById('start-button').addEventListener('click', startGame);
            document.getElementById('pause-button').addEventListener('click', togglePause);
            
            // Player Color Customization
            document.getElementById('p1-color').value = players[0].color;
            document.getElementById('p2-color').value = players[1].color;

            document.getElementById('p1-color').addEventListener('input', (e) => {
                players[0].color = e.target.value;
            });

            document.getElementById('p2-color').addEventListener('input', (e) => {
                players[1].color = e.target.value;
            });
            
            // Keyboard Controls
            document.addEventListener('keydown', (e) => {
                keys[e.key] = true;
                if (e.key === ' ' || e.key === 'Enter') e.preventDefault();
                if (e.key === 'p' || e.key === 'P') togglePause();
            });

            document.addEventListener('keyup', (e) => {
                keys[e.key] = false;
            });
        };
    </script>
    <style>
        /* Custom Arcade Styling */
        body {
            font-family: 'Press Start 2P', monospace;
            background-color: #1a202c; /* Dark background */
            color: #d1d5db; /* Light gray text */
        }
        .arcade-container {
            border: 8px solid #3b82f6; /* Blue Border */
            box-shadow: 0 0 40px rgba(59, 130, 246, 0.5), inset 0 0 20px rgba(59, 130, 246, 0.5);
            background-color: #0f172a; /* Darker interior */
            border-radius: 12px;
            overflow: hidden;
        }
        #game-canvas {
            display: block;
            background-color: #000000;
            border: 2px solid #3b82f6;
            margin: 10px auto;
        }
        .stat-card {
            background-color: #1e293b;
            border-radius: 8px;
            padding: 10px;
            box-shadow: 0 4px 6px rgba(0, 0, 0, 0.3);
        }
        .stat-value {
            font-size: 1.25rem;
            color: #fcd34d; /* Amber for values */
        }
        .arcade-button {
            padding: 10px 20px;
            border-radius: 6px;
            font-weight: bold;
            transition: all 0.1s;
            box-shadow: 0 4px 0 0 #0f172a;
            cursor: pointer;
            text-shadow: 1px 1px 0 #000;
        }
        .arcade-button:active {
            box-shadow: 0 1px 0 0 #0f172a;
            transform: translateY(3px);
        }
    </style>
</head>
<body class="p-4 flex flex-col items-center justify-center min-h-screen">

    <div class="w-full max-w-4xl arcade-container p-6">
        <h1 class="text-4xl text-center mb-4 text-emerald-400">DONA INVASORA</h1>
        <p class="text-xs text-center mb-4 text-gray-400">ID de Usuario: <span id="user-id-display" class="font-mono text-sm">Cargando...</span></p>

        <!-- Scoreboard and Stats -->
        <div class="grid grid-cols-3 gap-4 mb-6 text-center">
            <div class="stat-card">
                <div class="text-sm">PUNTUACIÓN</div>
                <div id="score-display" class="stat-value">0</div>
            </div>
            <div class="stat-card">
                <div class="text-sm">RÉCORD</div>
                <div id="high-score-display" class="stat-value">0</div>
            </div>
            <div class="stat-card">
                <div class="text-sm">TIEMPO</div>
                <div id="time-display" class="stat-value">0:00</div>
            </div>
        </div>

        <!-- Game Canvas -->
        <canvas id="game-canvas" class="rounded-lg"></canvas>

        <!-- Controls and Player Status -->
        <div class="grid grid-cols-2 gap-4 mt-6">
            <!-- Player 1 Status/Controls -->
            <div class="stat-card border-l-4 border-emerald-400">
                <h3 class="text-lg font-bold text-emerald-400 mb-1">JUGADOR 1 (W,A,S,D | Espacio)</h3>
                <p class="text-sm">Estado: <span id="p1-status" class="font-bold text-green-500">LISTO</span> | Puntos: <span id="p1-score" class="font-bold">0</span></p>
                <div class="flex items-center mt-2">
                    <label for="p1-color" class="text-sm mr-2">Color:</label>
                    <input type="color" id="p1-color" value="#34D399" class="w-8 h-8 rounded-full border-2 border-white cursor-pointer">
                </div>
            </div>

            <!-- Player 2 Status/Controls -->
            <div class="stat-card border-l-4 border-blue-400">
                <h3 class="text-lg font-bold text-blue-400 mb-1">JUGADOR 2 (Flechas | Enter)</h3>
                <p class="text-sm">Estado: <span id="p2-status" class="font-bold text-green-500">LISTO</span> | Puntos: <span id="p2-score" class="font-bold">0</span></p>
                <div class="flex items-center mt-2">
                    <label for="p2-color" class="text-sm mr-2">Color:</label>
                    <input type="color" id="p2-color" value="#60A5FA" class="w-8 h-8 rounded-full border-2 border-white cursor-pointer">
                </div>
            </div>
        </div>
        
        <!-- Game Buttons -->
        <div class="flex justify-center space-x-4 mt-6">
            <button id="start-button" class="arcade-button bg-green-500 hover:bg-green-600 text-white">
                Iniciar Juego
            </button>
            <button id="pause-button" class="arcade-button bg-yellow-500 hover:bg-yellow-600 text-black">
                Pausa
            </button>
        </div>

        <div class="text-xs text-gray-500 text-center mt-6">
            El audio puede tardar en activarse hasta el primer clic en el juego.
        </div>

    </div>

</body>
</html>