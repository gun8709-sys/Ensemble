import '../../../resources/ensemble-mobile/theme-art.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { connected } from './lib/engine';
import { startStore } from './lib/store';
import './lib/theme';
import './index.css';

if (connected) {
	startStore();
}

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
