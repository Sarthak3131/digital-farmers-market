import React from 'react';
import { Search, X, SlidersHorizontal, ArrowUpDown } from 'lucide-react';

const MARKETPLACE_CATEGORIES = [
  'All',
  'Vegetables',
  'Fruits',
  'Dairy',
  'Grains',
  'Organic',
  'Seeds',
  'Spices',
  'Herbs',
  'Exotic'
];

export default function ProductFilters({
  searchTerm,
  setSearchTerm,
  activeCategory,
  setActiveCategory,
  sortBy,
  setSortBy,
  inStockOnly,
  setInStockOnly,
  totalResults = 0,
  showCategoryTabs = true,
  onResetFilters
}) {
  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
    (showCategoryTabs && activeCategory && activeCategory !== 'All') ||
    sortBy !== 'newest' ||
    inStockOnly
  );

  return (
    <div className="w-full flex flex-col gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs mb-8">
      {/* Top Search and Controls Row */}
      <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        {/* Search Input Bar */}
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search farm produce (e.g. Tomato, Mango, Organic Wheat)..."
            className="w-full pl-10 pr-9 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white transition-all"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              aria-label="Clear search query"
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Sort and Stock Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* In Stock Only Toggle */}
          <button
            type="button"
            onClick={() => setInStockOnly(!inStockOnly)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border transition-colors ${
              inStockOnly
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${inStockOnly ? 'bg-emerald-600' : 'bg-slate-300'}`} />
            <span>In Stock Only</span>
          </button>

          {/* Sort Selector */}
          <div className="relative inline-flex items-center">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort products by"
              className="pl-8 pr-8 py-2 text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl text-slate-700 hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 appearance-none cursor-pointer"
            >
              <option value="newest">Sort: Newest</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="oldest">Sort: Oldest</option>
            </select>
          </div>

          {/* Reset Filters button */}
          {hasActiveFilters && onResetFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="text-xs font-medium text-rose-600 hover:text-rose-700 px-2.5 py-2 hover:bg-rose-50 rounded-xl transition-colors"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Category Pills (rendered only when showCategoryTabs is true) */}
      {showCategoryTabs && (
        <div className="pt-3 border-t border-slate-100 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          {MARKETPLACE_CATEGORIES.map((category) => {
            const isSelected = activeCategory === category;
            return (
              <button
                key={category}
                type="button"
                onClick={() => setActiveCategory(category)}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-all duration-150 ${
                  isSelected
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/80'
                }`}
              >
                {category}
              </button>
            );
          })}
        </div>
      )}

      {/* Results Count bar */}
      <div className="text-xs text-slate-500 font-medium pt-1 flex items-center justify-between">
        <span>
          Showing <strong className="text-slate-800 font-bold">{totalResults}</strong> {totalResults === 1 ? 'item' : 'items'}
        </span>
        {hasActiveFilters && (
          <span className="text-emerald-700 font-medium">
            Active filters applied
          </span>
        )}
      </div>
    </div>
  );
}
