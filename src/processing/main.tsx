import { createRoot } from 'react-dom/client';
import '../ui/theme.css';
import '../ui/page.css';
import './processing.css';
import { ProcessingApp } from './ProcessingApp';
import { getSettings } from '../shared/storage';
import { applyTheme } from '../ui/theme';

void getSettings().then((s) => applyTheme(s.theme)).catch(() => undefined);
createRoot(document.getElementById('root')!).render(<ProcessingApp />);
