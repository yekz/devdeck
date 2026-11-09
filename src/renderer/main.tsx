import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

// 记录脚本开始执行的时间，配合 App 里的 firstRows 量启动
(window as unknown as { __dd?: Record<string, number> }).__dd = {
  script: Math.round(performance.now()),
};

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
