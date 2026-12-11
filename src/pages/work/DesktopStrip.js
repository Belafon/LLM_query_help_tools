import React from 'react';
import { DESKTOP_NUMBERS } from './workPaths';

/** Four cells in a row, like the desktops themselves. Always stands next to the number in text. */
const DesktopStrip = ({ number }) => (
  <span className="work-strip" aria-hidden="true">
    {DESKTOP_NUMBERS.map(cell => <i key={cell} className={cell === number ? 'work-strip-on' : ''} />)}
  </span>
);

export default DesktopStrip;
