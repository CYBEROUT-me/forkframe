import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import '../shared/base.css';
import './editor.css';
import { App, exposeForTests } from './App';

exposeForTests();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
