import { useEffect } from 'react';

const TITLE_ENDINGS = { main: ' tasks', side: ' chat' };

/** The script user_data/cockpit-windows.ahk finds the windows by exactly these titles. */
export const describeWindow = (number, side) => `Desktop ${number}${TITLE_ENDINGS[side] || ''}`;

export default function useWindowTitle(title) {
  useEffect(() => { document.title = title; }, [title]);
}
