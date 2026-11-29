import React from 'react';
import { PackageOpen, AlertTriangle, RefreshCw } from 'lucide-react';
import ProductCard from './ProductCard';

export default function ProductGrid({
  products = [],
  loading = false,
  error = null,
  onRetry,
  onResetFilters
}) {
  // Loading Skeleton State
  if (loading) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 animate-pulse">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            className="flex flex-col bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs"
          >
            <div className="aspect-[4/3] bg-slate-200/70 w-full" />
            <div className="p-4 flex flex-col gap-3">
              <div className="h-3 bg-slate-200 rounded w-1/3" />
              <div className="h-5 bg-slate-200 rounded w-3/4" />
              <div className="h-3 bg-slate-100 rounded w-full" />
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <div className="h-5 bg-slate-200 rounded w-1/4" />
                <div className="h-8 bg-slate-200 rounded-xl w-1/4" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  // Error State
  if (error) {
    return (
      <div className="w-full flex flex-col items-center justify-center p-12 bg-white rounded-2xl border border-rose-200 shadow-xs text-center my-6">
        <div className="w-12 h-12 rounded-full bg-rose-50 flex items-center justify-center text-rose-600 mb-4">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <h3 className="text-base font-bold text-slate-900 mb-1">
          Unable to Load Products
        </h3>
        <p className="text-sm text-slate-500 max-w-md mb-6">
          {error}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Try Again</span>
          </button>
        )}
      </div>
    );
  }

  // Empty State
  if (!products || products.length === 0) {
    return (
      <div className="w-full flex flex-col items-center justify-center p-16 bg-white rounded-2xl border border-slate-200/80 shadow-xs text-center my-6">
        <div className="w-14 h-14 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mb-4">
          <PackageOpen className="w-7 h-7" />
        </div>
        <h3 className="text-base font-bold text-slate-900 mb-1">
          No Farm Produce Found
        </h3>
        <p className="text-sm text-slate-500 max-w-sm mb-6">
          We couldn't find any produce matching your current search or filters. Try adjusting your filters or search keywords.
        </p>
        {onResetFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-all"
          >
            Clear All Filters
          </button>
        )}
      </div>
    );
  }

  // Product Grid
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
      {products.map((product) => (
        <ProductCard
          key={product._id || product.id}
          product={product}
        />
      ))}
    </div>
  );
}
