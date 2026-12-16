import { createRoot } from 'react-dom/client';
import '../ui/theme.css';
import './popup.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);
