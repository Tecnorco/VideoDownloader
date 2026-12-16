import { createRoot } from 'react-dom/client';
import '../ui/theme.css';
import '../ui/page.css';
import { Settings } from './Settings';

createRoot(document.getElementById('root')!).render(<Settings />);
