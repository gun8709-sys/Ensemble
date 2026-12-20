// 창과 메인·엔진 사이의 다리. 엔진과는 MessagePort 로 직접 이야기한다.

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IEngineEvent, IEnsembleBridge, isEngineEvent, isRpcResponse } from '../shared/protocol.js';

type Port = Electron.IpcRendererEvent['ports'][number];
let port: Port | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
/** 엔진이 붙기 전에 온 요청. 붙으면 보낸다. */
const queued: { id: number; method: string; args: readonly unknown[] }[] = [];
const eventListeners = new Set<(event: IEngineEvent) => void>();
const reconnectListeners = new Set<() => void>();
let connections = 0;

ipcRenderer.on('engine-port', event => {
	const next = event.ports[0];
	if (!next) {
		return;
	}
	port?.close();
	port = next;
	// 엔진이 바뀌었으면 기다리던 요청은 답을 받을 수 없다.
	for (const [id, waiter] of pending) {
		if (!queued.some(item => item.id === id)) {
			waiter.reject(new Error('엔진이 다시 시작되었습니다. 다시 시도하세요.'));
			pending.delete(id);
		}
	}
	port.onmessage = (message: { data: unknown }) => {
		const data = message.data;
		if (isRpcResponse(data)) {
			const waiter = pending.get(data.id);
			if (waiter) {
				pending.delete(data.id);
				if (data.ok) {
					waiter.resolve(data.value);
				} else {
					waiter.reject(new Error(data.error));
				}
			}
		} else if (isEngineEvent(data)) {
			for (const listener of eventListeners) {
				listener(data);
			}
		}
	};
	port.start();
	for (const item of queued.splice(0)) {
		port.postMessage(item);
	}
	if (connections++ > 0) {
		for (const listener of reconnectListeners) {
			listener();
		}
	}
});

const bridge: IEnsembleBridge = {
	platform: process.platform,
	version: process.argv.find(arg => arg.startsWith('--ensemble-version='))?.slice('--ensemble-version='.length) ?? '',
	call(method, args) {
		return new Promise((resolve, reject) => {
			const id = nextId++;
			pending.set(id, { resolve, reject });
			const request = { id, method, args: [...args] };
			if (port) {
				port.postMessage(request);
			} else {
				queued.push(request);
			}
		});
	},
	onEvent(listener) {
		eventListeners.add(listener);
		return () => eventListeners.delete(listener);
	},
	onReconnect(listener) {
		reconnectListeners.add(listener);
		return () => reconnectListeners.delete(listener);
	},
	native: {
		pickFolder: defaultPath => ipcRenderer.invoke('native:pickFolder', defaultPath),
		pickFiles: () => ipcRenderer.invoke('native:pickFiles'),
		openPath: path => ipcRenderer.invoke('native:openPath', path),
		showItemInFolder: path => ipcRenderer.send('native:showItemInFolder', path),
		openExternal: url => ipcRenderer.invoke('native:openExternal', url),
		notify: (title, body) => ipcRenderer.send('native:notify', title, body),
		openTerminal: command => ipcRenderer.invoke('native:openTerminal', command),
		copyText: text => ipcRenderer.send('native:copyText', text),
		setTheme: (theme, background, symbol) => ipcRenderer.send('native:setTheme', theme, background, symbol),
		restart: () => ipcRenderer.send('native:restart'),
		setWindowControls: enabled => ipcRenderer.send('native:setWindowControls', enabled),
		getStartup: () => ipcRenderer.invoke('native:getStartup'),
		setStartup: change => ipcRenderer.invoke('native:setStartup', change),
		fileUrl: path => `ensemble-file:///${encodeURI(path.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F')}`,
		pathForFile: file => {
			try {
				return webUtils.getPathForFile(file);
			} catch {
				return '';
			}
		},
	},
};

contextBridge.exposeInMainWorld('ensemble', bridge);
