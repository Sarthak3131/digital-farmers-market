import React, { useState, useEffect } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import {
  LayoutDashboard,
  Package,
  ShoppingBag,
  Gavel,
  Store,
  DollarSign,
  ShieldCheck,
  User,
  Menu,
  X,
  LogOut,
  CheckCircle2,
} from "lucide-react";

/**
 * FarmerLayout
 * Responsive dashboard & navigation harness for TerraFresh Farmer Portal.
 * Supports persistent desktop sidebar, responsive mobile/tablet drawer with
 * backdrop, keyboard escape dismiss, scroll lock, and Step 4B design tokens.
 */
export default function FarmerLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  const sidebarLinks = [
    { name: "Overview", icon: LayoutDashboard, path: "/farmer", exact: true },
    { name: "Produce Inventory", icon: Package, path: "/farmer/products" },
    { name: "Produce Orders", icon: ShoppingBag, path: "/farmer/orders" },
    { name: "Live Auctions", icon: Gavel, path: "/farmer/live" },
    { name: "Farm Store", icon: Store, path: "/farmer/buy" },
    { name: "Earnings & Revenue", icon: DollarSign, path: "/farmer/earnings" },
    { name: "Verification", icon: ShieldCheck, path: "/farmer/verification" },
    { name: "Farmer Profile", icon: User, path: "/farmer/profile" },
  ];

  // Handle Escape key to dismiss drawer
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && isDrawerOpen) {
        setIsDrawerOpen(false);
      }
    };

    if (isDrawerOpen) {
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDrawerOpen]);

  // Prevent background scrolling while mobile drawer is open
  useEffect(() => {
    if (isDrawerOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = originalOverflow;
      };
    }
  }, [isDrawerOpen]);

  const handleLogout = () => {
    setIsDrawerOpen(false);
    logout();
    navigate("/login");
  };

  const isLinkActive = (link) => {
    if (link.exact) {
      return location.pathname === link.path;
    }
    return location.pathname.startsWith(link.path);
  };

  const renderSidebarContent = (isMobile = false) => (
    <div className="flex flex-col h-full">
      {/* Brand Header */}
      <div className="p-5 flex items-center justify-between border-b border-slate-800 shrink-0">
        <NavLink
          to="/farmer"
          className="flex items-center gap-3 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-lg"
          onClick={() => isMobile && setIsDrawerOpen(false)}
        >
          <div className="w-10 h-10 rounded-xl bg-emerald-600/20 border border-emerald-500/30 flex items-center justify-center text-xl shrink-0 group-hover:bg-emerald-600/30 transition-colors">
            🌱
          </div>
          <div>
            <span className="text-lg font-black tracking-tight text-white block leading-tight">
              TerraFresh
            </span>
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
              Farmer Portal
            </span>
          </div>
        </NavLink>

        {isMobile && (
          <button
            type="button"
            onClick={() => setIsDrawerOpen(false)}
            aria-label="Close navigation menu"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav
        className="flex-1 px-3 py-4 space-y-1 overflow-y-auto"
        aria-label="Farmer Portal navigation"
      >
        {sidebarLinks.map((link) => {
          const active = isLinkActive(link);
          const Icon = link.icon;
          return (
            <NavLink
              key={link.path}
              to={link.path}
              end={link.exact}
              onClick={() => isMobile && setIsDrawerOpen(false)}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                active
                  ? "bg-emerald-600 text-white font-semibold shadow-xs"
                  : "text-slate-300 hover:text-white hover:bg-slate-800/70"
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  active ? "text-white" : "text-slate-400 group-hover:text-slate-300"
                }`}
              />
              <span className="truncate">{link.name}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* User Footer Profile & Sign Out */}
      <div className="p-4 border-t border-slate-800 bg-slate-900/90 shrink-0">
        <div className="flex items-center gap-3 mb-3 px-1">
          <div className="w-9 h-9 rounded-xl bg-emerald-600/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-black text-sm shrink-0">
            {user?.name?.charAt(0) || "F"}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <p className="font-bold text-white text-xs truncate leading-tight">
                {user?.name || "Farmer"}
              </p>
              {user?.isVerified && (
                <CheckCircle2
                  className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                  title="Verified Producer"
                />
              )}
            </div>
            <p className="text-slate-400 text-[11px] truncate leading-tight mt-0.5">
              {user?.email || "farmer@terrafresh.com"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleLogout}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 hover:text-rose-200 border border-rose-500/20 rounded-xl transition-colors text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
        >
          <LogOut className="w-3.5 h-3.5 shrink-0" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-stone-50 font-sans text-slate-800 flex flex-col lg:flex-row">
      {/* Persistent Desktop Sidebar */}
      <aside
        className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 lg:z-30 bg-slate-900 border-r border-slate-800 text-white"
        aria-label="Farmer Portal Sidebar"
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer & Backdrop */}
      {isDrawerOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs transition-opacity duration-200"
            onClick={() => setIsDrawerOpen(false)}
            aria-hidden="true"
          />

          {/* Drawer Panel */}
          <aside
            id="farmer-mobile-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Farmer Portal navigation"
            className="fixed inset-y-0 left-0 w-72 max-w-[85vw] bg-slate-900 border-r border-slate-800 text-white z-50 flex flex-col shadow-2xl"
          >
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Page Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Mobile / Tablet Header Bar */}
        <header className="lg:hidden sticky top-0 z-20 flex items-center justify-between px-4 py-3 bg-slate-900 border-b border-slate-800 text-white shadow-xs">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setIsDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={isDrawerOpen}
              aria-controls="farmer-mobile-drawer"
              className="p-2 -ml-1 rounded-xl text-slate-300 hover:text-white hover:bg-slate-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <Menu className="w-5 h-5" />
            </button>

            <NavLink
              to="/farmer"
              className="flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-lg"
            >
              <span className="text-xl" aria-hidden="true">
                🌱
              </span>
              <span className="font-black text-base tracking-tight text-white">
                TerraFresh
              </span>
              <span className="text-[10px] font-bold bg-emerald-950 text-emerald-400 border border-emerald-800/60 px-2 py-0.5 rounded-full">
                Farmer
              </span>
            </NavLink>
          </div>

          <NavLink
            to="/farmer/profile"
            aria-label="View Farmer Profile"
            className="flex items-center gap-2 p-1 rounded-xl hover:bg-slate-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-bold text-xs">
              {user?.name?.charAt(0) || "F"}
            </div>
          </NavLink>
        </header>

        {/* Main Content View */}
        <main className="flex-1 min-w-0 w-full overflow-x-hidden">
          <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
