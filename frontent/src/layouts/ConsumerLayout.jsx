import React from 'react';
import { Outlet } from 'react-router-dom';
import Navbar from '../components/common/Navbar';
import Footer from '../components/common/Footer';

/**
 * ConsumerLayout
 * Unified responsive layout wrapper for all consumer-facing marketplace routes.
 * Provides sticky navigation header, main content Outlet, and platform footer.
 */
export default function ConsumerLayout() {
  return (
    <div className="min-h-screen flex flex-col bg-[#0f172a] font-sans overflow-x-hidden selection:bg-emerald-500 selection:text-white">
      <Navbar />
      <main className="flex-1 w-full max-w-full">
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}
