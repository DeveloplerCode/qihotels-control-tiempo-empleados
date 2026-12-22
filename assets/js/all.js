addEventListener("DOMContentLoaded", function () {
    // =========================================================================
    // 1. CONFIGURACIÓN DE ENTORNO (Estilo EDS environments.ts)
    // =========================================================================
    const isLocalHost =
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1" ||
        window.location.protocol === "file:";

    const savedApiOverride = localStorage.getItem("qisoftapp_timecontrol_api_url");
    const urlBase = (
        savedApiOverride ||
        (isLocalHost
            ? "http://localhost:3001"
            : "https://production.backend.qisoftapp.com")
    ).replace(/\/$/, "");

    const API = {
        urlBase: urlBase,
        urlControlTime: `${urlBase}/v1/time-control/controltime`,
        urlIn: `${urlBase}/v1/time-control`,
        urlInFacial: `${urlBase}/v1/time-control/image-facial`,
        urlVerifyToken: `${urlBase}/v1/employee-terminal/verify-code`,
        urlPairGenerate: `${urlBase}/v1/employee-terminal/pair/generate-association`,
        urlPairStatus: `${urlBase}/v1/employee-terminal/pair/status`,
        urlImage: `${urlBase}/v1/time-control/ximagesd`,
        urlAllEmployees: `${urlBase}/v1/time-control/all-employees`,
    };

    const STORAGE_KEYS = {
        UNLOCKED: "qisoftapp_timecontrol_unlocked",
        THEME: "qisoftapp_timecontrol_theme",
        PAIRING_UUID: "time_control_pairing_uuid",
        DB_TOKEN: "mzxappsmmssd777",
        DB_TYPE_TERMINAL: "mdasdwervas777",
        DB_DEVICE: "terminal_device",
    };

    // =========================================================================
    // 2. ESTADO GLOBAL DE LA APLICACIÓN
    // =========================================================================
    let isUnlocked = false;
    let isLogoutModalOpen = false;
    let isFacialModalOpen = false;
    let isDashboardInitialized = false;
    let isDarkMode = (localStorage.getItem(STORAGE_KEYS.THEME) || "dark") === "dark";
    let isPairingVerified = false;
    let currentPairingUuid = null;
    let pairingCountdownTimer = null;
    let pairingExpiresAtMs = null;
    let publicSocket = null;
    let authSocket = null;
    let hasAuthConnectedOnce = false;
    let isFetchingControlTime = false;
    let lastFetchAt = 0;
    let clockStarted = false;
    let networkBannerHideTimer = null;

    // Facial recognition runtime state
    let recognitionInterval = null;
    let facialCountdownInterval = null;
    let facialTimeoutId = null;
    let activeVideoStream = null;
    let isStoppingFacial = false;

    // =========================================================================
    // 3. SERVICIO DE SONIDO (Web Audio API + MP3 locales, estilo EDS)
    // =========================================================================
    const soundService = {
        audioCtx: null,
        getContext() {
            if (!this.audioCtx) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (AudioCtx) this.audioCtx = new AudioCtx();
            }
            if (this.audioCtx && this.audioCtx.state === "suspended") {
                this.audioCtx.resume().catch(() => {});
            }
            return this.audioCtx;
        },
        unlockAudio() {
            this.getContext();
            this.playKeypadSound();
        },
        playKeypadSound() {
            try {
                const ctx = this.getContext();
                if (!ctx) return;
                const now = ctx.currentTime;
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(800, now);
                gain.gain.setValueAtTime(0.1, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now);
                osc.stop(now + 0.08);
            } catch (_) {}
        },
        playSuccessSound() {
            try {
                const ctx = this.getContext();
                if (!ctx) return;
                const now = ctx.currentTime;
                [440, 554.37, 659.25].forEach((freq, idx) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.frequency.setValueAtTime(freq, now + idx * 0.08);
                    gain.gain.setValueAtTime(0.22, now + idx * 0.08);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.2);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + idx * 0.08);
                    osc.stop(now + idx * 0.08 + 0.22);
                });
            } catch (_) {}
        },
        playErrorSound() {
            try {
                const ctx = this.getContext();
                if (!ctx) return;
                const now = ctx.currentTime;
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "sawtooth";
                osc.frequency.setValueAtTime(150, now);
                osc.frequency.linearRampToValueAtTime(100, now + 0.2);
                gain.gain.setValueAtTime(0.22, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now);
                osc.stop(now + 0.25);
            } catch (_) {}
        },
    };

    // =========================================================================
    // 4. SERVICIO ANTI-REPOSO DE PANTALLA (Estilo EDS wakeLockService.js)
    // =========================================================================
    const wakeLockService = {
        sentinel: null,
        watchdog: null,
        running: false,
        async request() {
            if (!("wakeLock" in navigator)) return;
            try {
                this.sentinel = await navigator.wakeLock.request("screen");
                this.sentinel.addEventListener("release", () => {
                    this.sentinel = null;
                    if (this.running && document.visibilityState === "visible") {
                        setTimeout(() => this.request(), 1000);
                    }
                });
            } catch (_) {}
        },
        onVisibilityChange() {
            if (document.visibilityState === "visible" && wakeLockService.running) {
                wakeLockService.request();
            }
        },
        start() {
            if (this.running) return;
            this.running = true;
            this.request();
            document.addEventListener("visibilitychange", this.onVisibilityChange);
            this.watchdog = setInterval(() => {
                if (this.running && !this.sentinel) this.request();
            }, 60000);
        },
        stop() {
            this.running = false;
            document.removeEventListener("visibilitychange", this.onVisibilityChange);
            if (this.watchdog) {
                clearInterval(this.watchdog);
                this.watchdog = null;
            }
            if (this.sentinel) {
                this.sentinel.release().catch(() => {});
                this.sentinel = null;
            }
        },
    };

    // =========================================================================
    // 5. HELPERS DE STORAGE, UUID Y TEMA
    // =========================================================================
    function generateUuidV4() {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
        }
        return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
            const r = (Math.random() * 16) | 0;
            const v = c === "x" ? r : (r & 0x3) | 0x8;
            return v.toString(16);
        });
    }

    function getOrCreatePairingUuid() {
        let saved = localStorage.getItem(STORAGE_KEYS.PAIRING_UUID);
        if (!saved) {
            saved = generateUuidV4();
            localStorage.setItem(STORAGE_KEYS.PAIRING_UUID, saved);
        }
        return saved;
    }

    async function setTokenConfig(token) {
        await window.dbHelpers.setConfig(STORAGE_KEYS.DB_TOKEN, token);
    }

    async function getTokenConfig() {
        return await window.dbHelpers.getConfig(STORAGE_KEYS.DB_TOKEN);
    }

    async function setTypeTerminal(typeTerminal) {
        await window.dbHelpers.setConfig(STORAGE_KEYS.DB_TYPE_TERMINAL, typeTerminal);
    }

    async function getTypeTerminal() {
        return await window.dbHelpers.getConfig(STORAGE_KEYS.DB_TYPE_TERMINAL);
    }

    async function setDeviceConfig(device) {
        await window.dbHelpers.setConfig(STORAGE_KEYS.DB_DEVICE, device);
    }

    async function getDeviceConfig() {
        return await window.dbHelpers.getConfig(STORAGE_KEYS.DB_DEVICE);
    }

    async function clearStorage() {
        await window.dbHelpers.clearAuthSession();
        localStorage.setItem(STORAGE_KEYS.UNLOCKED, "false");
        localStorage.removeItem(STORAGE_KEYS.PAIRING_UUID);
    }

    function applyTheme() {
        if (isDarkMode) {
            document.body.classList.remove("eds-light-mode");
        } else {
            document.body.classList.add("eds-light-mode");
        }
        localStorage.setItem(STORAGE_KEYS.THEME, isDarkMode ? "dark" : "light");

        document.querySelectorAll(".theme-toggle-icon").forEach((icon) => {
            icon.className = isDarkMode
                ? "fas fa-sun theme-toggle-icon"
                : "fas fa-moon theme-toggle-icon";
        });
        document.querySelectorAll(".theme-toggle-label").forEach((label) => {
            label.textContent = isDarkMode ? "Modo Claro" : "Modo Oscuro";
        });
    }

    function toggleTheme() {
        isDarkMode = !isDarkMode;
        applyTheme();
    }

    function updateTerminalBadges(deviceName, typeTerminal) {
        const nameEl = document.getElementById("terminalNameBadge");
        const typeEl = document.getElementById("terminalTypeBadge");
        const logoutLabel = document.getElementById("logoutStationLabel");

        if (nameEl && deviceName) {
            nameEl.textContent = deviceName;
        }
        if (typeEl && typeTerminal) {
            typeEl.textContent = String(typeTerminal).toUpperCase();
        }
        if (logoutLabel && deviceName) {
            logoutLabel.textContent = `Terminal: ${deviceName}`;
        }
    }

    function updateSocketBadge(state, text) {
        const dot = document.getElementById("socketStatusDot");
        const label = document.getElementById("socketBadge");
        if (dot) {
            dot.className =
                "status-dot " +
                (state === "online"
                    ? "status-dot-online"
                    : state === "offline"
                    ? "status-dot-offline"
                    : "status-dot-connecting");
        }
        if (label) {
            label.textContent = text;
        }
    }

    function showNetworkBanner(type, message) {
        const banner = document.getElementById("networkBanner");
        const icon = document.getElementById("networkBannerIcon");
        const text = document.getElementById("networkBannerText");
        if (!banner || !icon || !text) return;

        if (networkBannerHideTimer) {
            clearTimeout(networkBannerHideTimer);
            networkBannerHideTimer = null;
        }

        banner.classList.remove("d-none-ct", "is-offline", "is-online");
        if (type === "offline") {
            banner.classList.add("is-offline");
            icon.className = "fas fa-wifi";
            text.textContent =
                message ||
                "⚠️ SIN CONEXIÓN A INTERNET — Modo Offline Activo (Se sincronizará automáticamente)";
        } else {
            banner.classList.add("is-online");
            icon.className = "fas fa-wifi";
            text.textContent =
                message || "¡Conexión a Internet Restablecida! El sistema está en línea.";
            networkBannerHideTimer = setTimeout(() => {
                banner.classList.add("d-none-ct");
            }, 5000);
        }
    }

    // =========================================================================
    // 6. PANTALLAS DE AUTENTICACIÓN: EMPAREJAMIENTO QR/6-CHAR + CÓDIGO 16-CHAR
    // =========================================================================
    function disconnectPublicSocket() {
        if (publicSocket) {
            publicSocket.removeAllListeners();
            publicSocket.disconnect();
            publicSocket = null;
        }
    }

    function disconnectAuthSocket() {
        if (authSocket) {
            authSocket.removeAllListeners();
            authSocket.disconnect();
            authSocket = null;
        }
        hasAuthConnectedOnce = false;
    }

    function stopPairingCountdown() {
        if (pairingCountdownTimer) {
            clearInterval(pairingCountdownTimer);
            pairingCountdownTimer = null;
        }
    }

    function updatePairingSocketUI(state, text) {
        const dot = document.getElementById("pairingSocketDot");
        const label = document.getElementById("pairingSocketStatus");
        if (dot) {
            dot.className =
                "status-dot " +
                (state === "online"
                    ? "status-dot-online"
                    : state === "offline"
                    ? "status-dot-offline"
                    : "status-dot-connecting");
        }
        if (label) label.textContent = text;
    }

    function startPairingCountdown(expiresAtIso, ttlSeconds) {
        stopPairingCountdown();
        const countdownEl = document.getElementById("pairingCountdown");
        pairingExpiresAtMs = expiresAtIso
            ? new Date(expiresAtIso).getTime()
            : Date.now() + (ttlSeconds || 600) * 1000;

        const tick = () => {
            const remainingSec = Math.max(0, Math.floor((pairingExpiresAtMs - Date.now()) / 1000));
            const mins = String(Math.floor(remainingSec / 60)).padStart(2, "0");
            const secs = String(remainingSec % 60).padStart(2, "0");
            if (countdownEl) {
                countdownEl.textContent =
                    remainingSec > 0 ? `Expira en ${mins}:${secs}` : "Código expirado, renovando...";
            }
            if (remainingSec <= 0) {
                stopPairingCountdown();
                if (!isUnlocked && navigator.onLine) {
                    requestPairingSession(false);
                }
            }
        };

        tick();
        pairingCountdownTimer = setInterval(tick, 1000);
    }

    async function checkPairingStatusFallback(uuid) {
        if (!uuid || isUnlocked || !navigator.onLine) return;
        try {
            const res = await axios.get(`${API.urlPairStatus}/${uuid}`);
            const data = res && res.data;
            if (data && (data.paired || data.status === "APPROVED") && data.token) {
                await handleUnlock(data);
            }
        } catch (err) {
            console.warn("[Pairing Fallback] Error consultando estado:", err);
        }
    }

    function connectPublicPairingSocket(sessionUuid) {
        disconnectPublicSocket();
        if (typeof io !== "function") {
            updatePairingSocketUI("offline", "Socket.IO no disponible");
            return;
        }

        updatePairingSocketUI("connecting", "Conectando canal de vinculación...");

        publicSocket = io(`${API.urlBase}/employee-terminal`, {
            transports: ["websocket", "polling"],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 3000,
            reconnectionDelayMax: 30000,
            timeout: 20000,
            auth: {},
        });

        const joinRoom = () => {
            updatePairingSocketUI("online", "Esperando aprobación desde el panel...");
            publicSocket.emit("join-device-room", { deviceId: sessionUuid }, (ack) => {
                console.log("[Pairing Socket] Join ACK:", ack);
            });
            // Por si la aprobación ocurrió durante una reconexión breve
            checkPairingStatusFallback(sessionUuid);
        };

        publicSocket.on("connect", joinRoom);
        publicSocket.on("disconnect", () => {
            updatePairingSocketUI("connecting", "Reconectando canal de vinculación...");
        });
        publicSocket.on("connect_error", () => {
            updatePairingSocketUI("offline", "Sin conexión con el servidor...");
        });

        const onPairingApproved = async (data) => {
            console.log("[Pairing Socket] Evento recibido:", data);
            if (
                data &&
                (data.status === "APPROVED" || data.paired) &&
                (data.token || data.device)
            ) {
                await handleUnlock(data);
            }
        };

        publicSocket.on("device-association-status", onPairingApproved);
        publicSocket.on("pairing:approved", onPairingApproved);
        publicSocket.on("pairing:status", onPairingApproved);
    }

    async function requestPairingSession(forceNewUuid = false) {
        const qrLoader = document.getElementById("pairingQrLoader");
        const qrImg = document.getElementById("pairingQrImg");
        const codeLoader = document.getElementById("pairingCodeLoader");
        const codeText = document.getElementById("pairingShortCode");

        if (qrLoader) qrLoader.classList.remove("d-none-ct");
        if (qrImg) qrImg.classList.add("d-none-ct");
        if (codeLoader) codeLoader.classList.remove("d-none-ct");
        if (codeText) codeText.classList.add("d-none-ct");

        if (forceNewUuid) {
            currentPairingUuid = generateUuidV4();
            localStorage.setItem(STORAGE_KEYS.PAIRING_UUID, currentPairingUuid);
        } else {
            currentPairingUuid = getOrCreatePairingUuid();
        }

        try {
            const response = await axios.post(
                API.urlPairGenerate,
                { idempotencyKey: currentPairingUuid },
                {
                    headers: {
                        "Idempotency-Key": currentPairingUuid,
                    },
                }
            );

            const payload =
                response.data && response.data.short_code
                    ? response.data
                    : response.data && response.data.data
                    ? response.data.data
                    : null;

            if (payload && payload.short_code) {
                if (payload.uuid && payload.uuid !== currentPairingUuid) {
                    currentPairingUuid = payload.uuid;
                    localStorage.setItem(STORAGE_KEYS.PAIRING_UUID, payload.uuid);
                }

                const shortCode = String(payload.short_code).toUpperCase();
                if (codeText) {
                    codeText.textContent = shortCode.split("").join(" ");
                    codeText.classList.remove("d-none-ct");
                }
                if (codeLoader) codeLoader.classList.add("d-none-ct");

                const qrTargetUrl = `${window.location.origin}${window.location.pathname}?code=${encodeURIComponent(
                    shortCode
                )}`;
                const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(
                    qrTargetUrl
                )}`;
                if (qrImg) {
                    qrImg.onload = () => {
                        if (qrLoader) qrLoader.classList.add("d-none-ct");
                        qrImg.classList.remove("d-none-ct");
                    };
                    qrImg.onerror = () => {
                        if (qrLoader) qrLoader.classList.add("d-none-ct");
                    };
                    qrImg.src = qrApiUrl;
                }

                startPairingCountdown(payload.expires_at, payload.ttl_seconds);
                connectPublicPairingSocket(currentPairingUuid);
            }
        } catch (err) {
            console.error("[Pairing] Error generando código de asociación:", err);
            updatePairingSocketUI("offline", "Error al obtener código. Reintenta.");
            if (codeLoader) codeLoader.classList.add("d-none-ct");
            if (codeText) {
                codeText.textContent = "ERROR";
                codeText.classList.remove("d-none-ct");
            }
        }
    }

    function showPairingScreen() {
        document.getElementById("moduloControlTiempos").classList.add("d-none-ct");
        document.getElementById("seccioncode").classList.add("d-none-ct");
        document.getElementById("seccionPairing").classList.remove("d-none-ct");
        document.body.classList.add("body-code");

        // Mostrar overlay anti-robot si aún no se verificó en esta sesión
        const overlay = document.getElementById("pairingVerifyOverlay");
        const wrapper = document.getElementById("pairingContentWrapper");
        if (!isPairingVerified) {
            if (overlay) overlay.classList.remove("d-none-ct");
            if (wrapper) wrapper.classList.add("pairing-blurred");
        } else {
            if (overlay) overlay.classList.add("d-none-ct");
            if (wrapper) wrapper.classList.remove("pairing-blurred");
        }

        requestPairingSession(false);
    }

    function showManualCodeScreen(prefillCode) {
        disconnectPublicSocket();
        stopPairingCountdown();

        document.getElementById("moduloControlTiempos").classList.add("d-none-ct");
        document.getElementById("seccionPairing").classList.add("d-none-ct");
        document.getElementById("seccioncode").classList.remove("d-none-ct");
        document.body.classList.add("body-code");

        clearManualCodeError();

        const codeInputs = document.querySelectorAll("#seccioncode .code-input");
        if (prefillCode) {
            const clean = prefillCode.toUpperCase().replace(/[^A-Z0-9]/g, "");
            if (clean.length === 16) {
                for (let i = 0; i < codeInputs.length; i++) {
                    codeInputs[i].value = clean.substring(i * 4, i * 4 + 4);
                }
                checkManualFormCompletion();
                const fullCode = `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(
                    8,
                    12
                )}-${clean.slice(12, 16)}`;
                verifyCode(fullCode);
                return;
            }
        }

        if (codeInputs[0]) {
            setTimeout(() => codeInputs[0].focus(), 120);
        }
    }

    // =========================================================================
    // 7. DESBLOQUEO (handleUnlock) Y CIERRE DE SESIÓN (handleLock) ESTILO EDS
    // =========================================================================
    async function handleUnlock(stationInfo) {
        if (stationInfo && stationInfo.token) {
            await setTokenConfig(stationInfo.token);
        }
        const typeTerminal =
            (stationInfo && stationInfo.typeTerminal) ||
            (stationInfo && stationInfo.device && stationInfo.device.typeTerminal) ||
            (await getTypeTerminal()) ||
            "documento";

        await setTypeTerminal(typeTerminal);

        if (stationInfo && stationInfo.device) {
            await setDeviceConfig(stationInfo.device);
            updateTerminalBadges(stationInfo.device.name || "Terminal", typeTerminal);
        } else {
            const savedDevice = await getDeviceConfig();
            updateTerminalBadges(
                (savedDevice && savedDevice.name) || "Terminal",
                typeTerminal
            );
        }

        localStorage.setItem(STORAGE_KEYS.UNLOCKED, "true");
        localStorage.removeItem(STORAGE_KEYS.PAIRING_UUID);

        disconnectPublicSocket();
        stopPairingCountdown();

        // Limpiar query param ?code= si existía
        if (window.location.search && window.location.search.includes("code=")) {
            const cleanUrl = `${window.location.origin}${window.location.pathname}`;
            window.history.replaceState({}, document.title, cleanUrl);
        }

        isUnlocked = true;
        soundService.playSuccessSound();

        document.body.classList.remove("body-code");
        document.getElementById("seccionPairing").classList.add("d-none-ct");
        document.getElementById("seccioncode").classList.add("d-none-ct");
        document.getElementById("moduloControlTiempos").classList.remove("d-none-ct");

        await startUnlockedSession();
    }

    async function handleLock(reasonMessage) {
        isUnlocked = false;
        isLogoutModalOpen = false;
        stopFacialCamera();
        disconnectAuthSocket();
        wakeLockService.stop();

        const logoutModal = document.getElementById("logoutModal");
        if (logoutModal) logoutModal.classList.add("d-none-ct");

        await clearStorage();

        if (reasonMessage) {
            Swal.fire({
                title: "Sesión finalizada",
                text: reasonMessage,
                icon: "warning",
                confirmButtonColor: "#ea580c",
            });
        }

        isPairingVerified = false;
        showPairingScreen();
    }

    // =========================================================================
    // 8. SOCKET AUTENTICADO EN TIEMPO REAL (Estilo EDS App.jsx)
    // =========================================================================
    async function connectAuthSocket() {
        disconnectAuthSocket();
        if (typeof io !== "function") return;

        const token = await getTokenConfig();
        if (!token) return;

        updateSocketBadge("connecting", "Conectando tiempo real...");

        authSocket = io(`${API.urlBase}/employee-terminal`, {
            transports: ["websocket", "polling"],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 3000,
            reconnectionDelayMax: 60000,
            timeout: 20000,
            auth: { token },
        });

        authSocket.on("connect", () => {
            const wasReconnect = hasAuthConnectedOnce;
            hasAuthConnectedOnce = true;
            updateSocketBadge("online", "Tiempo real activo");
            if (wasReconnect && isUnlocked) {
                syncOfflinePunches();
                getControlTiempos(true);
            }
        });

        authSocket.on("disconnect", () => {
            updateSocketBadge("connecting", "Reconectando...");
        });

        authSocket.on("connect_error", () => {
            updateSocketBadge("offline", "Sin conexión tiempo real");
        });

        // Actualización en tiempo real de empleados en turno
        authSocket.on("time-control:updated", () => {
            if (isUnlocked && navigator.onLine) {
                getControlTiempos(true);
            }
        });

        // Cambios en configuración de la terminal (ej. cambio documento <-> facial o nombre)
        authSocket.on("terminal:updated", async (updatedDevice) => {
            if (!updatedDevice) return;
            if (updatedDevice.typeTerminal) {
                await setTypeTerminal(updatedDevice.typeTerminal);
            }
            const currentDevice = (await getDeviceConfig()) || {};
            const merged = Object.assign({}, currentDevice, updatedDevice);
            await setDeviceConfig(merged);
            updateTerminalBadges(merged.name || "Terminal", merged.typeTerminal);
        });

        // Revocación remota al desactivar la terminal desde el panel
        authSocket.on("terminal:revoked", (payload) => {
            handleLock(
                (payload && payload.reason) ||
                    "Esta terminal fue desactivada desde el panel administrativo."
            );
        });

        // Comandos de recarga remota (para TVs/kioskos sin tocarlos)
        const handleRemoteReload = () => {
            console.log("[Terminal Remote] Orden de recarga remota recibida.");
            window.location.reload();
        };
        authSocket.on("system:reload", handleRemoteReload);
        authSocket.on("terminal:reload", handleRemoteReload);
        authSocket.on("app:reload", handleRemoteReload);
    }

    // =========================================================================
    // 9. INICIALIZACIÓN DEL DASHBOARD DESBLOQUEADO
    // =========================================================================
    async function startUnlockedSession() {
        wakeLockService.start();

        const savedDevice = await getDeviceConfig();
        const savedType = await getTypeTerminal();
        updateTerminalBadges(
            (savedDevice && savedDevice.name) || "Terminal",
            savedType || "documento"
        );

        if (!clockStarted) {
            clockStarted = true;
            HoraActual();
        }

        if (!isDashboardInitialized) {
            isDashboardInitialized = true;
            checkIsConnectedInternet();
            setupFocusGuard();
        }

        checkInitInternet();
        await connectAuthSocket();
        await getControlTiempos(false);
        syncAllEmployees();
        safeFocusScanner();
    }

    function safeFocusScanner() {
        if (!isUnlocked || isLogoutModalOpen || isFacialModalOpen) return;
        const el = document.getElementById("focusMe");
        if (el && !el.disabled) {
            el.focus();
        }
    }

    function setupFocusGuard() {
        const el = document.getElementById("focusMe");
        if (!el) return;

        el.addEventListener("blur", () => {
            setTimeout(() => {
                safeFocusScanner();
            }, 0);
        });
    }

    function HoraActual() {
        const thisMoment = new Date();
        let hora = thisMoment.getHours();
        const ampm = hora > 11 ? "p.m." : "a.m.";
        if (hora > 12) hora = hora - 12;
        if (hora === 0) hora = 12;
        const horaStr = hora < 10 ? "0" + hora : String(hora);
        const minStr =
            thisMoment.getMinutes() < 10
                ? "0" + thisMoment.getMinutes()
                : String(thisMoment.getMinutes());
        const segStr =
            thisMoment.getSeconds() < 10
                ? "0" + thisMoment.getSeconds()
                : String(thisMoment.getSeconds());

        const relojEl = document.getElementById("contenedor_reloj");
        if (relojEl) {
            relojEl.innerHTML = `${horaStr} : ${minStr} : ${segStr} ${ampm}`;
        }
        setTimeout(HoraActual, 1000);
    }

    // =========================================================================
    // 10. DETECCIÓN ONLINE / OFFLINE Y SINCRONIZACIÓN DE MARCACIONES OFFLINE
    // =========================================================================
    function checkIsConnectedInternet() {
        const handleOffline = () => {
            const onlineEl = document.getElementById("isOnline");
            if (onlineEl) onlineEl.innerHTML = "Offline";
            document.body.classList.add("offline-mode");
            const icon = document.getElementById("wifiIcon");
            if (icon) icon.className = "fas fa-wifi-slash";
            soundService.playErrorSound();
            showNetworkBanner("offline");
        };

        const handleOnline = () => {
            const onlineEl = document.getElementById("isOnline");
            if (onlineEl) onlineEl.innerHTML = "Online";
            document.body.classList.remove("offline-mode");
            const icon = document.getElementById("wifiIcon");
            if (icon) icon.className = "fas fa-wifi";
            soundService.playSuccessSound();
            showNetworkBanner("online");

            setTimeout(() => {
                if (isUnlocked) {
                    syncOfflinePunches();
                    getControlTiempos(true);
                } else {
                    requestPairingSession(false);
                }
            }, 1000);
        };

        window.addEventListener("offline", handleOffline);
        window.addEventListener("online", handleOnline);

        // Fallback por si el navegador no dispara el evento online/offline
        setInterval(() => {
            const isOfflineUI = document.body.classList.contains("offline-mode");
            if (navigator.onLine && isOfflineUI) {
                handleOnline();
            } else if (!navigator.onLine && !isOfflineUI) {
                handleOffline();
            }
        }, 3000);
    }

    function checkInitInternet() {
        if (navigator.onLine) {
            const onlineEl = document.getElementById("isOnline");
            if (onlineEl) onlineEl.innerHTML = "Online";
            document.body.classList.remove("offline-mode");
            const icon = document.getElementById("wifiIcon");
            if (icon) icon.className = "fas fa-wifi";
            setTimeout(() => {
                syncOfflinePunches();
            }, 1000);
        } else {
            const onlineEl = document.getElementById("isOnline");
            if (onlineEl) onlineEl.innerHTML = "Offline";
            document.body.classList.add("offline-mode");
            const icon = document.getElementById("wifiIcon");
            if (icon) icon.className = "fas fa-wifi-slash";
            showNetworkBanner("offline");
        }
    }

    async function syncOfflinePunches() {
        try {
            const punches = await window.dbHelpers.getAllOfflinePunches();
            if (punches && punches.length > 0) {
                console.log(`Iniciando sincronización de ${punches.length} marcaciones...`);
                let successCount = 0;
                let errorCount = 0;
                for (const punch of punches) {
                    try {
                        const httpRequest = requestAxios();
                        const res = await httpRequest.post(API.urlIn, {
                            empleadoDni: punch.empleadoDni,
                            typeTerminal: punch.typeTerminal,
                            type: punch.type || "system",
                            timestamp: punch.timestamp,
                            action: punch.action,
                        });

                        if (res && res.data) {
                            await window.dbHelpers.removeOfflinePunch(punch.id);
                            successCount++;
                        }
                    } catch (e) {
                        if (e.response && e.response.status >= 400 && e.response.status < 500) {
                            await window.dbHelpers.removeOfflinePunch(punch.id);
                            console.error("Marcación rechazada (4xx), eliminada de cola.", punch, e.response.data);
                            errorCount++;
                        } else {
                            errorCount++;
                            console.error("Fallo de red o servidor (5xx) sincronizando marcación:", punch.empleadoDni, e);
                        }
                    }
                }

                if (successCount > 0 && errorCount === 0) {
                    Swal.fire({
                        title: "Sincronización Completa",
                        text: "Las marcaciones offline han sido enviadas al servidor.",
                        icon: "success",
                        toast: true,
                        position: "top-end",
                        showConfirmButton: false,
                        timer: 3000,
                    });
                    getControlTiempos(true);
                } else if (successCount > 0 && errorCount > 0) {
                    Swal.fire({
                        title: "Sincronización Parcial",
                        text: "Algunas marcaciones se sincronizaron, pero otras fallaron.",
                        icon: "warning",
                        toast: true,
                        position: "top-end",
                        showConfirmButton: false,
                        timer: 3000,
                    });
                    getControlTiempos(true);
                } else if (successCount === 0 && errorCount > 0) {
                    Swal.fire({
                        title: "Error de Sincronización",
                        text: "Las marcaciones no pudieron ser enviadas. Verifica la consola.",
                        icon: "error",
                        toast: true,
                        position: "top-end",
                        showConfirmButton: false,
                        timer: 4000,
                    });
                }
            }
        } catch (err) {
            console.error("Error leyendo marcaciones offline:", err);
        }
    }

    // =========================================================================
    // 11. CONTROL DE TIEMPOS: CONSULTA, RENDERIZADO Y MARCACIONES
    // =========================================================================
    function showPreloadCard() {
        document.getElementById("preloadCard").classList.remove("d-none");
        document.getElementById("focusMe").disabled = true;
    }

    function hidePreloadCard() {
        document.getElementById("preloadCard").classList.add("d-none");
        document.getElementById("focusMe").disabled = false;
    }

    function ponerCursor() {
        const input = document.getElementById("focusMe");
        if (input) {
            input.value = "";
            safeFocusScanner();
        }
    }

    async function applyPendingOfflinePunchesToData(data) {
        if (!data || !data.employees) return data;

        const mergedData = JSON.parse(JSON.stringify(data));
        const pendingPunches = await window.dbHelpers.getAllOfflinePunches();

        if (!pendingPunches || pendingPunches.length === 0) {
            return mergedData;
        }

        for (const punch of pendingPunches) {
            const localEmployee = await window.dbHelpers.getEmployeeByDocument(punch.empleadoDni);
            if (localEmployee) {
                updateOfflineActiveEmployees(mergedData, punch.empleadoDni, localEmployee);
            }
        }

        return mergedData;
    }

    async function getControlTiempos(silent = false) {
        const now = Date.now();
        if (isFetchingControlTime) return;
        if (silent && now - lastFetchAt < 1500) return;

        if (!navigator.onLine) {
            const cachedData = await window.dbHelpers.getActiveEmployees();
            if (cachedData) {
                const finalData = await applyPendingOfflinePunchesToData(cachedData);
                printEmployeesInShift(finalData);
            }
            safeFocusScanner();
            return;
        }

        isFetchingControlTime = true;
        lastFetchAt = now;

        const httpRequest = requestAxios();
        if (!silent) showPreloadCard();

        try {
            const response = await httpRequest.get(`?_t=${Date.now()}`);
            const { ok, data } = response.data;
            if (!silent) hidePreloadCard();
            ponerCursor();

            if (!ok) {
                if (response.data.message === "No se encontraron control de tiempos creados.") {
                    printEmployeesInShift({ employees: [] });
                } else {
                    Swal.fire({
                        title: "¡Error!",
                        text: response.data.message,
                        showConfirmButton: false,
                        timer: 3000,
                    });
                }
                return;
            }

            if (data && data.token) {
                await setTokenConfig(data.token);
            }

            if (data && data.typeTerminal) {
                await setTypeTerminal(data.typeTerminal);
            }

            if (data && (data.terminalName || data.typeTerminal)) {
                const savedDevice = (await getDeviceConfig()) || {};
                const deviceName = data.terminalName || savedDevice.name || "Terminal";
                updateTerminalBadges(deviceName, data.typeTerminal || savedDevice.typeTerminal);
            }

            await window.dbHelpers.saveActiveEmployees(data);
            const finalData = await applyPendingOfflinePunchesToData(data);
            printEmployeesInShift(finalData);
        } catch (error) {
            if (!error.response) {
                const onlineEl = document.getElementById("isOnline");
                if (onlineEl) onlineEl.innerHTML = "Offline";
                document.body.classList.add("offline-mode");
                const icon = document.getElementById("wifiIcon");
                if (icon) icon.className = "fas fa-wifi-slash";
            }

            if (!silent) hidePreloadCard();
            ponerCursor();
            const cachedData = await window.dbHelpers.getActiveEmployees();
            if (cachedData) {
                const finalData = await applyPendingOfflinePunchesToData(cachedData);
                printEmployeesInShift(finalData);
            }
        } finally {
            isFetchingControlTime = false;
            safeFocusScanner();
        }
    }

    async function syncAllEmployees() {
        if (!navigator.onLine) return;

        try {
            const httpRequest = requestAxios();
            const response = await httpRequest.get(API.urlAllEmployees);

            if (response.data && response.data.ok) {
                const employees = response.data.data;
                await window.dbHelpers.saveAllEmployeesList(employees);
                console.log(`[Offline Sync] Caché de empleados actualizada: ${employees.length} empleados.`);

                employees.forEach((emp) => {
                    if (emp.employee_avatar && emp.tenantId) {
                        const imgUrl = `${API.urlImage}/${emp.employee_avatar}/${emp.tenantId}`;
                        fetch(imgUrl, { mode: "no-cors" }).catch(() => {});
                    }
                });
            }
        } catch (error) {
            console.error("[Offline Sync] Error obteniendo todos los empleados:", error);
        }
    }

    function printEmployeesInShift(data) {
        const list = (data && data.employees) || [];
        const totalItems = list.reduce((total, employee) => total + employee.items.length, 0);

        document.getElementById("countActivos").innerHTML = totalItems;

        if (list.length <= 0) {
            document.getElementById("workers").innerHTML = "";
            return;
        }

        let section = "";
        for (let index = 0; index < list.length; index++) {
            section += `<section class="px-3 py-2 border-cuadrilla col-md-3">
                    <span><span class="h5 titulo-cargo">${list[index].position.toUpperCase()}</span> &nbsp;&nbsp;&nbsp; <span class="h6 text-muted">(${list[index].items.length})</span></span>`;
            section += `<div class="row">`;

            list[index].items.forEach((valor) => {
                const offlineBadge = valor.isOffline
                    ? `<span class="badge bg-warning text-dark position-absolute top-0 end-0 translate-middle p-1 rounded-pill" style="font-size: 0.6rem; z-index: 10;">Offline</span>`
                    : "";

                section += `<article class="text-center col-md-4 position-relative">
                            ${offlineBadge}
                            <div class="d-inline-block rounded-circle overflow-hidden">
                                <img src="${API.urlImage}/${valor.empleado.employee_avatar}/${valor.empleado.tenantId}"
                                class="img-fluid img-circle mb-2 shadowed"
                                alt="Foto de ${valor.empleado.name}">
                            </div>
                            <strong class="d-block mt-2">${valor.empleado.name}</strong>
                        </article>`;
            });

            section += `</div></section>`;
        }

        document.getElementById("workers").innerHTML = section;
    }

    function sonido(value) {
        try {
            let src = "sound/offline.mp3";
            if (value === "ingreso" || value === "tarde") {
                src = "sound/welcome.mp3";
            } else if (value === "salida") {
                src = "sound/bye.mp3";
            } else if (value === "no") {
                src = "sound/again.mp3";
            }
            const sound = new Audio(src);
            sound.play().catch(() => {});
            ponerCursor();
            return {
                play: () => sound.play().catch(() => {}),
                onEnd: (callback) => sound.addEventListener("ended", callback),
            };
        } catch (_) {
            return {
                play: () => {},
                onEnd: (cb) => setTimeout(cb, 300),
            };
        }
    }

    // =========================================================================
    // 12. CLIENTES AXIOS (Autenticado y Público)
    // =========================================================================
    function requestAxios() {
        const instance = axios.create({
            baseURL: API.urlControlTime,
        });

        instance.interceptors.request.use(async (reqConfig) => {
            const token = await getTokenConfig();
            if (token) {
                reqConfig.headers["Authorization"] = "Bearer " + token;
            }
            return reqConfig;
        });

        instance.interceptors.response.use(
            (response) => response,
            async (error) => {
                hidePreloadCard();
                console.error("Error axios requestAxios:", error);

                if (error.response && error.response.status === 401) {
                    await handleLock("La sesión de esta terminal expiró o fue revocada.");
                }
                return Promise.reject(error);
            }
        );

        return instance;
    }

    function requestAxiosCode() {
        return axios.create({
            baseURL: API.urlBase,
        });
    }

    // =========================================================================
    // 13. MARCACIÓN ONLINE / OFFLINE Y RECONOCIMIENTO FACIAL
    // =========================================================================
    function purifyDocumentUser(identifier) {
        const identifierNumeric = String(identifier).trim().replace(/[^0-9]/g, "");
        return parseInt(identifierNumeric, 10);
    }

    function updateOfflineActiveEmployees(cachedData, dni, localEmployee) {
        if (!cachedData || !cachedData.employees) return false;
        let found = false;
        let modified = false;

        for (let i = 0; i < cachedData.employees.length; i++) {
            const positionGroup = cachedData.employees[i];
            const originalLength = positionGroup.items.length;
            positionGroup.items = positionGroup.items.filter(
                (item) => item.empleado.document_number != dni
            );

            if (positionGroup.items.length < originalLength) {
                found = true;
                modified = true;
                if (positionGroup.items.length === 0) {
                    cachedData.employees.splice(i, 1);
                    i--;
                }
            }
        }

        if (!found && localEmployee) {
            const positionName =
                localEmployee.position && localEmployee.position.name
                    ? localEmployee.position.name
                    : "Desconocido";
            const newControlTime = {
                id: "offline-" + Date.now(),
                empleado: localEmployee,
                isOffline: true,
            };

            const groupIndex = cachedData.employees.findIndex((g) => g.position === positionName);
            if (groupIndex >= 0) {
                cachedData.employees[groupIndex].items.unshift(newControlTime);
            } else {
                cachedData.employees.unshift({
                    position: positionName,
                    items: [newControlTime],
                });
            }
            modified = true;
        }

        return modified;
    }

    async function processOfflinePunch(dni, typeTerminalStorage, isFacialEntrance = false) {
        const onlineEl = document.getElementById("isOnline");
        if (onlineEl) onlineEl.innerHTML = "Offline";
        document.body.classList.add("offline-mode");
        const icon = document.getElementById("wifiIcon");
        if (icon) icon.className = "fas fa-wifi-slash";

        hidePreloadCard();
        document.getElementById("focusMe").value = "";

        const localEmployee = await window.dbHelpers.getEmployeeByDocument(dni);

        let isIngreso = true;
        const cachedData = await window.dbHelpers.getActiveEmployees();
        if (cachedData) {
            const preData = await applyPendingOfflinePunchesToData(cachedData);
            if (preData && preData.employees) {
                for (let i = 0; i < preData.employees.length; i++) {
                    if (
                        preData.employees[i].items.some(
                            (item) => item.empleado.document_number == dni
                        )
                    ) {
                        isIngreso = false;
                        break;
                    }
                }
            }
        }

        await window.dbHelpers.addOfflinePunch({
            empleadoDni: dni,
            typeTerminal: typeTerminalStorage,
            type: "system",
            timestamp: new Date().toISOString(),
            action: isIngreso ? "in" : "out",
        });

        if (isFacialEntrance) {
            stopFacialCamera();
        }

        if (cachedData) {
            const finalData = await applyPendingOfflinePunchesToData(cachedData);
            printEmployeesInShift(finalData);
        }

        if (localEmployee) {
            const employeeImg =
                localEmployee.employee_avatar && localEmployee.tenantId
                    ? `${API.urlImage}/${localEmployee.employee_avatar}/${localEmployee.tenantId}`
                    : "./assets/img/user-default.png";

            Swal.fire({
                title: `${localEmployee.name} ${localEmployee.last_name}`,
                text: isIngreso ? "Ingreso Offline Guardado" : "Salida Offline Guardada",
                imageUrl: employeeImg,
                imageWidth: 150,
                imageHeight: 150,
                imageAlt: "Foto Empleado",
                showConfirmButton: false,
                timer: 3000,
            });
        } else {
            Swal.fire({
                title: "Marcación Offline",
                text: "Guardada localmente. Se enviará al reconectar.",
                icon: "info",
                showConfirmButton: false,
                timer: 3000,
            });
        }

        sonido(isIngreso ? "ingreso" : "salida");
        ponerCursor();
    }

    async function crearControlTiempos(identifier) {
        if (!identifier) return;

        const httpRequest = requestAxios();
        const typeTerminalStorage = (await getTypeTerminal()) || "documento";

        if (typeTerminalStorage === "facial") {
            crearControlTiemposFacial(identifier);
            return;
        }

        const dni = purifyDocumentUser(identifier);
        if (isNaN(dni)) {
            ponerCursor();
            return;
        }

        showPreloadCard();

        if (navigator.onLine) {
            httpRequest
                .post(API.urlIn, {
                    empleadoDni: dni,
                    typeTerminal: typeTerminalStorage,
                    type: "user",
                })
                .then(async (response) => {
                    const { ok, data, message } = response.data;
                    const sound = data && data.sound;

                    hidePreloadCard();
                    ponerCursor();

                    if (!ok) {
                        Swal.fire({
                            title: "¡Error!",
                            text: message,
                            showConfirmButton: false,
                            timer: 3000,
                        });
                        return;
                    }

                    if (data && data.response && data.response.data) {
                        await window.dbHelpers.saveActiveEmployees(data.response.data);
                        printEmployeesInShift(data.response.data);
                    }
                    sonido(sound);
                })
                .catch((error) => {
                    if (!error.response) {
                        processOfflinePunch(dni, typeTerminalStorage, false);
                    } else {
                        hidePreloadCard();
                        ponerCursor();
                        Swal.fire({
                            title: "¡Error!",
                            text:
                                (error.response.data && error.response.data.message) ||
                                "/" + error,
                            showConfirmButton: false,
                            timer: 3000,
                        });
                    }
                });
        } else {
            processOfflinePunch(dni, typeTerminalStorage, false);
        }
    }

    async function crearControlTiemposEntranceFacial(dni) {
        if (!dni) return;
        const httpRequest = requestAxios();
        const typeTerminalStorage = (await getTypeTerminal()) || "facial";

        stopFacialCamera();
        showPreloadCard();

        if (navigator.onLine) {
            httpRequest
                .post(API.urlIn, {
                    empleadoDni: dni,
                    typeTerminal: typeTerminalStorage,
                    type: "user",
                })
                .then(async (response) => {
                    const { ok, data, hasErrors, message } = response.data;
                    const sound = data && data.sound;
                    hidePreloadCard();
                    ponerCursor();

                    if (hasErrors && message === "El tipo de terminal no coincide.") {
                        getControlTiempos(true);
                        return;
                    }

                    if (!ok) {
                        Swal.fire({
                            title: "¡Error!",
                            text: message,
                            showConfirmButton: false,
                            timer: 3000,
                        });
                        return;
                    }

                    if (data && data.response && data.response.data) {
                        await window.dbHelpers.saveActiveEmployees(data.response.data);
                        printEmployeesInShift(data.response.data);
                    }
                    sonido(sound);
                })
                .catch((error) => {
                    if (!error.response) {
                        processOfflinePunch(dni, typeTerminalStorage, true);
                    } else {
                        hidePreloadCard();
                        ponerCursor();
                        Swal.fire({
                            title: "¡Error!",
                            text:
                                (error.response.data && error.response.data.message) ||
                                "/" + error,
                            showConfirmButton: false,
                            timer: 3000,
                        });
                    }
                });
        } else {
            processOfflinePunch(dni, typeTerminalStorage, true);
        }
    }

    async function crearControlTiemposFacial(identifier) {
        if (!identifier) return;
        const httpRequest = requestAxios();
        const dni = purifyDocumentUser(identifier);
        if (isNaN(dni)) {
            ponerCursor();
            return;
        }
        const typeTerminalStorage = (await getTypeTerminal()) || "facial";

        if (!navigator.onLine) {
            Swal.fire({
                title: "Modo Offline",
                text: "El reconocimiento facial requiere internet. Espere a que regrese la conexión.",
                icon: "warning",
                confirmButtonText: "Entendido",
            });
            ponerCursor();
            return;
        }

        showPreloadCard();
        httpRequest
            .post(API.urlInFacial, {
                empleadoDni: dni,
                typeTerminal: typeTerminalStorage,
                type: "user",
            })
            .then((response) => {
                const { ok, hasErrors, message } = response.data;
                hidePreloadCard();
                ponerCursor();

                if (hasErrors && message === "El tipo de terminal no coincide.") {
                    getControlTiempos(true);
                    return;
                }

                if (hasErrors || !ok) {
                    Swal.fire({
                        title: "¡Error!",
                        text: message,
                        showConfirmButton: false,
                        timer: 3000,
                    });
                    return;
                }

                const image = `${API.urlImage}/${response.data.data.employee.employee_avatar}/${response.data.data.search}`;
                startVideo(image, dni);
                startCounter();
            })
            .catch((error) => {
                hidePreloadCard();
                ponerCursor();
                Swal.fire({
                    title: "¡Error!",
                    text:
                        (error.response && error.response.data && error.response.data.message) ||
                        "/" + error,
                    showConfirmButton: false,
                    timer: 3000,
                });
            });
    }

    function stopFacialCamera() {
        isFacialModalOpen = false;
        isStoppingFacial = true;

        if (recognitionInterval) {
            clearInterval(recognitionInterval);
            recognitionInterval = null;
        }
        if (facialCountdownInterval) {
            clearInterval(facialCountdownInterval);
            facialCountdownInterval = null;
        }
        if (facialTimeoutId) {
            clearTimeout(facialTimeoutId);
            facialTimeoutId = null;
        }
        if (activeVideoStream) {
            activeVideoStream.getTracks().forEach((track) => track.stop());
            activeVideoStream = null;
        }
        const video = document.getElementById("videoElement");
        if (video) {
            video.srcObject = null;
        }
        const modalCheck = document.getElementById("modal_custom-1");
        if (modalCheck && modalCheck.checked) {
            modalCheck.checked = false;
        }
        safeFocusScanner();
    }

    function startCounter() {
        const countdownNumber = document.querySelector(".countdown-number");
        let seconds = 10;
        if (countdownNumber) countdownNumber.textContent = String(seconds);

        if (facialCountdownInterval) clearInterval(facialCountdownInterval);
        if (facialTimeoutId) clearTimeout(facialTimeoutId);

        facialCountdownInterval = setInterval(() => {
            seconds--;
            if (countdownNumber) countdownNumber.textContent = String(Math.max(0, seconds));
            if (seconds <= 0) {
                clearInterval(facialCountdownInterval);
                facialCountdownInterval = null;
            }
        }, 1000);

        facialTimeoutId = setTimeout(() => {
            stopFacialCamera();
        }, 10000);
    }

    async function getPhotoDescriptor(photoUrl) {
        const photo = await faceapi.fetchImage(photoUrl);
        const photoDetections = await faceapi
            .detectSingleFace(photo, new faceapi.TinyFaceDetectorOptions())
            .withFaceLandmarks()
            .withFaceDescriptor();

        if (!photoDetections) {
            throw new Error("No se detectó ningún rostro en la foto.");
        }
        return photoDetections.descriptor;
    }

    async function startVideo(image, dni) {
        isFacialModalOpen = true;
        isStoppingFacial = false;

        const modalCheck = document.getElementById("modal_custom-1");
        if (modalCheck && !modalCheck.checked) {
            modalCheck.checked = true;
        }

        const video = document.getElementById("videoElement");
        const canvas = document.getElementById("canvasElement");

        try {
            activeVideoStream = await navigator.mediaDevices.getUserMedia({ video: {} });
            video.srcObject = activeVideoStream;

            const onPlay = async () => {
                video.removeEventListener("play", onPlay);
                const displaySize = { width: video.width || 540, height: video.height || 380 };
                faceapi.matchDimensions(canvas, displaySize);

                try {
                    const photoDescriptor = await getPhotoDescriptor(image);

                    if (recognitionInterval) clearInterval(recognitionInterval);

                    recognitionInterval = setInterval(async () => {
                        if (isStoppingFacial) return;
                        const videoDetections = await faceapi
                            .detectAllFaces(video, new faceapi.TinyFaceDetectorOptions())
                            .withFaceLandmarks()
                            .withFaceDescriptors();

                        if (isStoppingFacial) return;

                        if (videoDetections.length > 0) {
                            const videoDescriptor = videoDetections[0].descriptor;
                            const distance = faceapi.euclideanDistance(
                                photoDescriptor,
                                videoDescriptor
                            );

                            if (distance < 0.6) {
                                isStoppingFacial = true;
                                clearInterval(recognitionInterval);
                                recognitionInterval = null;
                                crearControlTiemposEntranceFacial(dni);
                            }
                        }
                    }, 150);
                } catch (err) {
                    console.error("[Facial] Error analizando foto:", err);
                    stopFacialCamera();
                    Swal.fire({
                        title: "¡Error!",
                        text: err.message || "No se pudo validar el rostro.",
                        icon: "error",
                        timer: 3000,
                        showConfirmButton: false,
                    });
                }
            };

            video.addEventListener("play", onPlay);
        } catch (err) {
            console.error("[Facial] Error abriendo cámara:", err);
            stopFacialCamera();
            Swal.fire({
                title: "¡Error!",
                text: "No se pudo acceder a la cámara.",
                icon: "error",
                timer: 3000,
                showConfirmButton: false,
            });
        }
    }

    // =========================================================================
    // 14. FORMULARIO CÓDIGO MANUAL DE 16 DÍGITOS (CodeLockScreen)
    // =========================================================================
    function showManualCodeError(msg) {
        soundService.playErrorSound();
        const errBox = document.getElementById("manualCodeError");
        const errText = document.getElementById("manualCodeErrorText");
        const card = document.getElementById("manualCodeCard");
        if (errText) errText.textContent = msg;
        if (errBox) errBox.classList.remove("d-none-ct");
        if (card) {
            card.classList.remove("shake-error");
            void card.offsetWidth;
            card.classList.add("shake-error");
        }
    }

    function clearManualCodeError() {
        const errBox = document.getElementById("manualCodeError");
        if (errBox) errBox.classList.add("d-none-ct");
    }

    function checkManualFormCompletion() {
        const submitBtn = document.getElementById("submitBtn");
        const codeInputs = document.querySelectorAll("#seccioncode .code-input");
        let allFilled = true;
        codeInputs.forEach((input) => {
            if (input.value.length !== 4) allFilled = false;
        });
        if (submitBtn) submitBtn.disabled = !allFilled;
        return allFilled;
    }

    async function verifyCode(code) {
        if (!code) return;
        const submitBtn = document.getElementById("submitBtn");
        const submitBtnText = document.getElementById("submitBtnText");
        if (submitBtn) submitBtn.disabled = true;
        if (submitBtnText) submitBtnText.textContent = "Verificando Código...";

        try {
            const httpRequest = requestAxiosCode();
            const response = await httpRequest.post(API.urlVerifyToken, { code });
            const { ok, data, message } = response.data;

            if (!ok || !data || !data.token) {
                showManualCodeError(message || "Código de autorización inválido.");
                return;
            }

            await handleUnlock({
                token: data.token,
                typeTerminal: data.typeTerminal,
                device: data.device,
            });
        } catch (error) {
            showManualCodeError(
                (error.response && error.response.data && error.response.data.message) ||
                    "No se pudo conectar con el servidor para verificar el código."
            );
        } finally {
            if (submitBtnText) submitBtnText.textContent = "Autorizar Acceso";
            checkManualFormCompletion();
        }
    }

    function bindStaticUIEvents() {
        // Theme switchers
        const themeBtnPairing = document.getElementById("themeTogglePairing");
        const themeBtnManual = document.getElementById("themeToggleManual");
        if (themeBtnPairing) themeBtnPairing.addEventListener("click", toggleTheme);
        if (themeBtnManual) themeBtnManual.addEventListener("click", toggleTheme);

        // Anti-robot / Audio-unlock overlay
        const verifyOverlay = document.getElementById("pairingVerifyOverlay");
        if (verifyOverlay) {
            verifyOverlay.addEventListener("click", () => {
                soundService.unlockAudio();
                isPairingVerified = true;
                verifyOverlay.classList.add("d-none-ct");
                const wrapper = document.getElementById("pairingContentWrapper");
                if (wrapper) wrapper.classList.remove("pairing-blurred");
            });
        }

        // Regenerate short code button
        const regenBtn = document.getElementById("regenerateCodeBtn");
        if (regenBtn) {
            regenBtn.addEventListener("click", () => {
                soundService.playKeypadSound();
                requestPairingSession(false);
            });
        }

        // Switch between QR/6-char pairing and 16-char manual code
        const switchToManualBtn = document.getElementById("switchToManualBtn");
        if (switchToManualBtn) {
            switchToManualBtn.addEventListener("click", () => {
                soundService.playKeypadSound();
                showManualCodeScreen();
            });
        }

        const switchToPairingBtn = document.getElementById("switchToPairingBtn");
        if (switchToPairingBtn) {
            switchToPairingBtn.addEventListener("click", () => {
                soundService.playKeypadSound();
                showPairingScreen();
            });
        }

        // Logout button + modal (EDS style)
        const logoutBtn = document.getElementById("logoutBtn");
        const logoutModal = document.getElementById("logoutModal");
        const cancelLogoutBtn = document.getElementById("cancelLogoutBtn");
        const confirmLogoutBtn = document.getElementById("confirmLogoutBtn");

        if (logoutBtn && logoutModal) {
            logoutBtn.addEventListener("click", () => {
                isLogoutModalOpen = true;
                logoutModal.classList.remove("d-none-ct");
            });
        }
        if (cancelLogoutBtn && logoutModal) {
            cancelLogoutBtn.addEventListener("click", () => {
                isLogoutModalOpen = false;
                logoutModal.classList.add("d-none-ct");
                safeFocusScanner();
            });
        }
        if (confirmLogoutBtn) {
            confirmLogoutBtn.addEventListener("click", () => {
                handleLock();
            });
        }

        // Manual 16-char code inputs
        const submitBtn = document.getElementById("submitBtn");
        const codeInputs = document.querySelectorAll("#seccioncode .code-input");

        codeInputs.forEach((input) => {
            input.addEventListener("paste", function (e) {
                e.preventDefault();
                soundService.playKeypadSound();
                clearManualCodeError();
                const pastedText = (e.clipboardData || window.clipboardData).getData("text");
                const cleanText = pastedText.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

                for (let i = 0; i < codeInputs.length; i++) {
                    codeInputs[i].value = cleanText.substring(i * 4, i * 4 + 4);
                }

                checkManualFormCompletion();

                const targetIndex = Math.min(Math.floor(cleanText.length / 4), codeInputs.length - 1);
                codeInputs[targetIndex].focus();
            });

            input.addEventListener("input", function () {
                soundService.playKeypadSound();
                clearManualCodeError();
                this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
                checkManualFormCompletion();

                if (this.value.length === 4) {
                    const nextIndex = parseInt(this.dataset.index, 10) + 1;
                    if (nextIndex < codeInputs.length) {
                        codeInputs[nextIndex].focus();
                    }
                }
            });

            input.addEventListener("keydown", function (e) {
                if (e.key === "Backspace" && this.value.length === 0) {
                    const prevIndex = parseInt(this.dataset.index, 10) - 1;
                    if (prevIndex >= 0) {
                        codeInputs[prevIndex].focus();
                    }
                } else if (e.key === "Enter" && checkManualFormCompletion()) {
                    submitBtn.click();
                }
            });
        });

        if (submitBtn) {
            submitBtn.addEventListener("click", function () {
                if (checkManualFormCompletion()) {
                    const parts = [];
                    codeInputs.forEach((input) => parts.push(input.value));
                    verifyCode(parts.join("-"));
                }
            });
        }

        // Scanner input keydown
        const focusMe = document.getElementById("focusMe");
        if (focusMe) {
            focusMe.addEventListener("keydown", (event) => {
                if (event.key === "Tab" || event.key === "Enter") {
                    event.preventDefault();
                    const identifier = focusMe.value.trim();
                    crearControlTiempos(identifier);
                    safeFocusScanner();
                }
            });
        }

        // Cierre manual del modal facial si se hace clic fuera
        const modalCheck = document.getElementById("modal_custom-1");
        if (modalCheck) {
            modalCheck.addEventListener("change", () => {
                if (!modalCheck.checked && isFacialModalOpen) {
                    stopFacialCamera();
                }
            });
        }
    }

    // =========================================================================
    // 15. ARRANQUE DE LA APLICACIÓN (Igual que App.jsx useEffect inicial)
    // =========================================================================
    async function bootstrap() {
        applyTheme();
        bindStaticUIEvents();

        try {
            await window.dbHelpers.initDB();
        } catch (e) {
            console.error("DB Init Error:", e);
            return;
        }

        const storedToken = await getTokenConfig();
        if (storedToken) {
            isUnlocked = true;
            localStorage.setItem(STORAGE_KEYS.UNLOCKED, "true");
            document.body.classList.remove("body-code");
            document.getElementById("seccionPairing").classList.add("d-none-ct");
            document.getElementById("seccioncode").classList.add("d-none-ct");
            document.getElementById("moduloControlTiempos").classList.remove("d-none-ct");
            await startUnlockedSession();
            return;
        }

        // No está desbloqueado: revisar ?code= en URL (como App.jsx)
        const urlParams = new URLSearchParams(window.location.search);
        const codeParam = urlParams.get("code");
        if (codeParam && codeParam.replace(/[^A-Za-z0-9]/g, "").length === 16) {
            showManualCodeScreen(codeParam);
        } else {
            showPairingScreen();
        }
    }

    bootstrap();
});
