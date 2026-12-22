const DB_NAME = 'QiSoftAppDB';
const DB_VERSION = 2;

let db;

function initDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onerror = (event) => {
            console.error("Error abriendo IndexedDB:", event.target.error);
            reject(event.target.error);
        };

        request.onsuccess = (event) => {
            db = event.target.result;
            resolve(db);
        };

        request.onupgradeneeded = (event) => {
            db = event.target.result;
            
            // Store para configuración (key-value)
            if (!db.objectStoreNames.contains('config')) {
                db.createObjectStore('config', { keyPath: 'key' });
            }

            // Store para marcaciones offline
            if (!db.objectStoreNames.contains('punches')) {
                db.createObjectStore('punches', { keyPath: 'id', autoIncrement: true });
            }

            // Store para empleados activos
            if (!db.objectStoreNames.contains('employees')) {
                db.createObjectStore('employees', { keyPath: 'id' });
            }

            // Store para TODOS los empleados (Offline Autónomo)
            if (!db.objectStoreNames.contains('all_employees')) {
                db.createObjectStore('all_employees', { keyPath: 'document_number' });
            }
        };
    });
}

function setConfig(key, value) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['config'], 'readwrite');
        const store = transaction.objectStore('config');
        const request = store.put({ key: key, value: value });
        request.onsuccess = () => resolve();
        request.onerror = (e) => reject(e.target.error);
    });
}

function getConfig(key) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['config'], 'readonly');
        const store = transaction.objectStore('config');
        const request = store.get(key);
        request.onsuccess = () => resolve(request.result ? request.result.value : null);
        request.onerror = (e) => reject(e.target.error);
    });
}

function removeConfig(key) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['config'], 'readwrite');
        const store = transaction.objectStore('config');
        const request = store.delete(key);
        request.onsuccess = () => resolve();
        request.onerror = (e) => reject(e.target.error);
    });
}

function addOfflinePunch(punch) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['punches'], 'readwrite');
        const store = transaction.objectStore('punches');
        const request = store.add(punch);
        request.onsuccess = () => resolve(request.result);
        request.onerror = (e) => reject(e.target.error);
    });
}

function getAllOfflinePunches() {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['punches'], 'readonly');
        const store = transaction.objectStore('punches');
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = (e) => reject(e.target.error);
    });
}

function removeOfflinePunch(id) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['punches'], 'readwrite');
        const store = transaction.objectStore('punches');
        const request = store.delete(id);
        request.onsuccess = () => resolve();
        request.onerror = (e) => reject(e.target.error);
    });
}

function saveActiveEmployees(data) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['employees'], 'readwrite');
        const store = transaction.objectStore('employees');
        const request = store.put({ id: 'active_list', data: data });
        request.onsuccess = () => resolve();
        request.onerror = (e) => reject(e.target.error);
    });
}

function getActiveEmployees() {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['employees'], 'readonly');
        const store = transaction.objectStore('employees');
        const request = store.get('active_list');
        request.onsuccess = () => resolve(request.result ? request.result.data : null);
        request.onerror = (e) => reject(e.target.error);
    });
}

function saveAllEmployeesList(employeesArray) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['all_employees'], 'readwrite');
        const store = transaction.objectStore('all_employees');
        
        // Limpiamos primero por si eliminaron a alguien
        const clearReq = store.clear();
        clearReq.onsuccess = () => {
            employeesArray.forEach(emp => {
                store.put(emp); // emp tiene document_number como keyPath
            });
            resolve();
        };
        clearReq.onerror = (e) => reject(e.target.error);
    });
}

function getEmployeeByDocument(documentNumber) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(['all_employees'], 'readonly');
        const store = transaction.objectStore('all_employees');
        // documentNumber debe ser string o int dependiendo de como lo guardamos (en backend es string o guardamos int)
        const request = store.get(documentNumber.toString());
        request.onsuccess = () => resolve(request.result);
        request.onerror = (e) => reject(e.target.error);
    });
}

async function clearAuthSession() {
    await removeConfig("mzxappsmmssd777");
    await removeConfig("mdasdwervas777");
    await removeConfig("terminal_device");
}

window.dbHelpers = {
    initDB,
    setConfig,
    getConfig,
    removeConfig,
    clearAuthSession,
    addOfflinePunch,
    getAllOfflinePunches,
    removeOfflinePunch,
    saveActiveEmployees,
    getActiveEmployees,
    saveAllEmployeesList,
    getEmployeeByDocument
};
