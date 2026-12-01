import { useEffect, useState } from 'react';
import { today } from './data-formula';

/** The local date, re-rendering when it changes: TODAY() and the calendar's marker must not stop at midnight. */
export function useToday() {
  const [day, setDay] = useState(today);
  useEffect(() => {
    let timer = 0;
    const check = () => {
      window.clearTimeout(timer);
      setDay(today());
      const now = new Date();
      timer = window.setTimeout(check, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 500);
    };
    check();
    // Timers stand still while the computer sleeps, so the date is looked at again whenever the window comes back.
    const shown = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', shown);
    window.addEventListener('focus', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('focus', check);
    };
  }, []);
  return day;
}
