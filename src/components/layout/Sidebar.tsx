import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Upload,
  BarChart2,
  Package,
  Tag,
  FileSpreadsheet,
  Settings,
  HelpCircle,
  BookOpen,
  LogOut,
  Users,
  History,
  ChevronDown,
  ChevronRight,
  FilePen,
  X,
} from 'lucide-react';
import { mobileNav, useMobileNavOpen } from './mobileNav';
import { useApp } from '../../context/AppContext';
import { ViewType } from '../../types';
import { useAuth } from '../../auth/AuthContext';
import { ROLE_LABELS } from '../../api/types';
import { isEntryActive, visibleNav, type NavEntry } from './navMenu';
import logo from '../../assets/qorloop-logo.png';

type NavItem = { label: string; view: ViewType; icon: React.ElementType; active: boolean; count?: number; countTone?: 'brand' | 'muted' };

const ICONS: Partial<Record<ViewType, React.ElementType>> = {
  dashboard: LayoutDashboard,
  'update-files': FilePen,
  uploads: Upload,
  'outputs-generate': FileSpreadsheet,
  'how-it-works': BookOpen,
  catalogue: Package,
  markups: Tag,
  reports: BarChart2,
  activity: History,
  templates: FileSpreadsheet,
  team: Users,
  settings: Settings,
  onboarding: HelpCircle,
};

export const Sidebar: React.FC = () => {
  const { currentView, navigate, logout } = useApp();
  const { me, can } = useAuth();
  const tenantName = me?.tenant.name ?? '';
  const userName = me?.user.name ?? '';
  const userId = me?.user.id;
  const roleLabel = me ? ROLE_LABELS[me.role] : '';
  // Navigation follows the permissions the server returned for this session (navMenu.ts). The server still enforces them.
  const groups = visibleNav(can);

  // The slide-in menu (below lg) closes when a screen is chosen and on Escape.
  const mobileOpen = useMobileNavOpen();
  useEffect(() => { mobileNav.close(); }, [currentView]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') mobileNav.close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  // Admin is always closed when the app loads (and for another user); the chevron opens it until the next load, and
  // opening a screen that lives in it opens the group. An open choice is not remembered.
  const [adminOpen, setAdminOpen] = useState(false);
  useEffect(() => setAdminOpen(false), [userId]);
  const adminHasActive = groups.some((g) => g.id === 'admin' && g.items.some((i) => isEntryActive(i, currentView)));
  useEffect(() => {
    if (adminHasActive) setAdminOpen(true);
  }, [adminHasActive, currentView]);

  const toItem = (e: NavEntry): NavItem => ({
    label: e.label,
    view: e.view,
    icon: ICONS[e.view] ?? FileSpreadsheet,
    active: isEntryActive(e, currentView),
  });

  const NavButton: React.FC<{ item: NavItem }> = ({ item }) => {
    const Icon = item.icon;
    const active = item.active;
    return (
      <button
        onClick={() => { navigate(item.view); mobileNav.close(); }}
        aria-current={active ? 'page' : undefined}
        className={`relative w-full flex items-center gap-3 px-3 py-2 text-[0.8438rem] rounded-[0.625rem] transition-colors text-left ${
          active
            ? 'bg-gradient-to-r from-[#00D9A9]/20 to-[#00D9A9]/[0.04] text-white font-semibold'
            : 'text-[#BFD6D1] font-medium hover:text-white hover:bg-white/[0.05]'
        }`}
      >
        {active && (
          <span className="absolute -left-3.5 top-2 h-5 w-[0.1875rem] rounded-r bg-[#00FFD2] shadow-[0_0_12px_#00FFD2]" />
        )}
        <Icon className={`w-[1.125rem] h-[1.125rem] shrink-0 ${active ? 'text-[#00FFD2]' : 'text-[#7FA8A0]'}`} />
        <span className="truncate">{item.label}</span>
        {item.count !== undefined && (
          <span
            className={`ml-auto text-[0.75rem] font-bold rounded-full px-1.5 min-w-[1.25rem] text-center ${
              item.countTone === 'brand' ? 'bg-[#00D9A9] text-[#031E1B]' : 'bg-white/10 text-[#BFD6D1]'
            }`}
          >
            {item.count}
          </span>
        )}
      </button>
    );
  };

  const initials = userName
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <>
    {/* Below lg the sidebar slides in over the page; the backdrop closes it. */}
    {mobileOpen && <div className="fixed inset-0 z-30 bg-black/45 lg:hidden" onClick={mobileNav.close} aria-hidden />}
    <aside
      id="app-sidebar"
      className={`q-sidebar w-[15.5rem] max-w-[85vw] shrink-0 h-screen flex flex-col justify-between pt-5 pb-4 px-3.5 overflow-y-auto
        fixed inset-y-0 left-0 z-40 transition-transform duration-200 motion-reduce:transition-none
        lg:sticky lg:top-0 lg:z-20 lg:translate-x-0 lg:visible
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full invisible'}`}
    >
      <div>
        {/* Brand */}
        <div className="flex items-start justify-between gap-2">
          <button onClick={() => navigate('dashboard')} className="px-2.5 pb-5 block select-none" title="Qorloop">
            <img src={logo} alt="Qorloop — Connect Predict Act" className="h-[3.25rem] w-auto" />
          </button>
          <button type="button" onClick={mobileNav.close} aria-label="Close menu" className="lg:hidden p-2 rounded-lg text-[#BFD6D1] hover:text-white hover:bg-white/10">
            <X className="w-5 h-5" aria-hidden />
          </button>
        </div>

        {/* Workspace */}
        <div className="mx-1 mb-3 flex items-center gap-2.5 rounded-xl border border-[#8CFFE7]/15 bg-white/[0.06] px-3 py-2.5">
          <div className="w-[1.875rem] h-[1.875rem] shrink-0 rounded-lg bg-gradient-to-br from-[#00D9A9] to-[#027864] text-[#031E1B] text-[0.875rem] font-extrabold flex items-center justify-center">
            {tenantName
              .split(' ')
              .map((w) => w[0])
              .join('')
              .slice(0, 2)
              .toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[0.875rem] font-semibold text-white truncate">{tenantName}</div>
            <div className="text-[0.75rem] text-[#8FB8B0] truncate">{roleLabel}</div>
          </div>
        </div>

        {groups.map((g) => {
          const collapsible = g.id === 'admin';
          const open = !collapsible || adminOpen;
          const listId = `nav-group-${g.id}`;
          return (
            <div key={g.id} role="group" aria-label={g.title}>
              {collapsible ? (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={listId}
                  data-has-active={adminHasActive ? 'true' : undefined}
                  onClick={() => setAdminOpen(!open)}
                  className={`w-full flex items-center justify-between px-3 pt-3.5 pb-1.5 text-[0.6563rem] font-bold uppercase tracking-[1.2px] hover:text-white ${
                    !open && adminHasActive ? 'text-[#00FFD2]' : 'text-[#5F8F86]'
                  }`}
                >
                  <span>{g.title}</span>
                  {open ? <ChevronDown className="w-3.5 h-3.5" aria-hidden /> : <ChevronRight className="w-3.5 h-3.5" aria-hidden />}
                </button>
              ) : (
                <div className="px-3 pt-3.5 pb-1.5 text-[0.6563rem] font-bold uppercase tracking-[1.2px] text-[#5F8F86]">{g.title}</div>
              )}
              {open && (
                <nav id={listId} className="space-y-0.5">
                  {g.items.map((e) => (
                    <NavButton key={e.view} item={toItem(e)} />
                  ))}
                </nav>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom */}
      <div className="pt-3 mt-6 border-t border-[#8CFFE7]/10">
        <div className="mt-2 flex items-center gap-2.5 rounded-xl bg-white/[0.05] px-3 py-2.5">
          <button
            type="button" onClick={() => { navigate('account'); mobileNav.close(); }} title="Your account" aria-label="Your account"
            aria-current={currentView === 'account' ? 'page' : undefined}
            className="min-w-0 flex-1 flex items-center gap-2.5 text-left rounded-lg -m-1 p-1 hover:bg-white/10"
          >
            <span className="w-8 h-8 rounded-full bg-[#D9D9D9] text-[#06443D] text-xs font-bold flex items-center justify-center shrink-0">
              {initials}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[0.875rem] font-semibold text-white truncate">{userName}</span>
              <span className="block text-[0.75rem] text-[#8FB8B0] truncate">{roleLabel}</span>
            </span>
          </button>
          <button onClick={logout} title="Sign out" className="p-1 rounded-md text-[#7FA8A0] hover:text-white hover:bg-white/10">
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
    </>
  );
};
