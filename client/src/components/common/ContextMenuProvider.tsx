import React, { createContext, useContext, useMemo, useState } from 'react';
import { Menu, type MenuItem, type MenuProps } from './Menu';

type ContextMenuConfig = {
  items: MenuItem[];
  /** Accessible name, "Actions for {name}". */
  label?: string;
  testId?: string;
  onClose?: () => void;
} & Pick<MenuProps, 'heading' | 'keepClear' | 'alignRight'>
  & ({ x: number; y: number; top?: number; at?: undefined } | { at: HTMLElement; x?: undefined; y?: undefined; top?: undefined });

interface ContextMenuContextType {
  showContextMenu: (config: ContextMenuConfig) => void;
  hideContextMenu: () => void;
}

const ContextMenuContext = createContext<ContextMenuContextType | null>(null);

export const useContextMenu = () => {
  const ctx = useContext(ContextMenuContext);
  if (!ctx) throw new Error('useContextMenu must be used within ContextMenuProvider');
  return ctx;
};

export const ContextMenuProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [config, setConfig] = useState<ContextMenuConfig | null>(null);
  // Stable value: a new object on every open/close re-rendered every tree row that uses the context.
  const value = useMemo(() => ({ showContextMenu: setConfig, hideContextMenu: () => setConfig(null) }), []);

  return (
    <ContextMenuContext.Provider value={value}>
      {children}
      {config && (
        <Menu
          key={config.at ? config.label : `${config.x},${config.y}`}
          at={config.at ?? { x: config.x, y: config.y, top: config.top }}
          alignRight={config.alignRight ?? !!config.at}
          heading={config.heading}
          keepClear={config.keepClear}
          testId={config.testId}
          label={config.label ?? 'Actions'}
          separatorTestId="context-menu-separator"
          items={config.items.map((i) => ({ testId: 'context-menu-item', ...i }))}
          onClose={() => { config.onClose?.(); setConfig(null); }}
        />
      )}
    </ContextMenuContext.Provider>
  );
};
