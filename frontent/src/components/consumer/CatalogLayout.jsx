import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { ArrowLeft, Sparkles, CheckCircle2 } from 'lucide-react';
import productService from '../../services/productService';
import ProductFilters from './ProductFilters';
import ProductGrid from './ProductGrid';

export default function CatalogLayout({
  fixedCategory = null,
  title = 'Farm Produce Marketplace',
  subtitle = 'Order direct from local farmers with verified origin and transparent pricing.',
  icon = '🌱',
  showCategoryTabs = false
}) {
  const [searchParams, setSearchParams] = useSearchParams();

  // Search & Filter State
  const [searchTerm, setSearchTerm] = useState(searchParams.get('search') || '');
  const [activeCategory, setActiveCategory] = useState(
    fixedCategory || searchParams.get('category') || 'All'
  );
  const [sortBy, setSortBy] = useState('newest');
  const [inStockOnly, setInStockOnly] = useState(false);

  // Products & Fetch State
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchProducts = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const params = {};
      const catToQuery = fixedCategory || activeCategory;
      if (catToQuery && catToQuery !== 'All') {
        params.category = catToQuery;
      }
      if (searchTerm.trim()) {
        params.search = searchTerm.trim();
      }
      if (sortBy === 'price_asc' || sortBy === 'price_desc' || sortBy === 'oldest') {
        params.sort = sortBy;
      }

      const rawData = await productService.getProducts(params);

      // Defensive filtering to exclude test artifacts
      const cleanData = (Array.isArray(rawData) ? rawData : []).filter(
        item => !/^(STEP-|SEC-|TEST-)/i.test(item.name) && !item.isTest
      );

      setProducts(cleanData);
    } catch (err) {
      console.error('Failed to fetch catalog products:', err);
      setError('Unable to load live catalog products. Please check your network connection.');
    } finally {
      setLoading(false);
    }
  }, [fixedCategory, activeCategory, searchTerm, sortBy]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const handleResetFilters = () => {
    setSearchTerm('');
    if (!fixedCategory) {
      setActiveCategory('All');
      searchParams.delete('category');
    }
    searchParams.delete('search');
    setSearchParams(searchParams);
    setSortBy('newest');
    setInStockOnly(false);
  };

  const handleCategoryChange = (newCat) => {
    setActiveCategory(newCat);
    if (newCat === 'All') {
      searchParams.delete('category');
    } else {
      searchParams.set('category', newCat);
    }
    setSearchParams(searchParams);
  };

  // Filter products by inStockOnly if enabled
  const displayedProducts = products.filter((p) => {
    if (inStockOnly) {
      return Number(p.stock) > 0 && p.status !== 'sold_out';
    }
    return true;
  });

  return (
    <div className="min-h-screen bg-slate-50 font-sans text-slate-900 pb-20">
      {/* Page Header */}
      <div className="bg-white border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
          {/* Breadcrumb / Back Navigation */}
          <div className="flex items-center gap-2 mb-4 text-xs font-semibold text-slate-500">
            <Link
              to="/consumer/home"
              className="hover:text-emerald-700 transition-colors inline-flex items-center gap-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Home
            </Link>
            <span>/</span>
            {fixedCategory ? (
              <>
                <Link
                  to="/consumer/products"
                  className="hover:text-emerald-700 transition-colors"
                >
                  Marketplace
                </Link>
                <span>/</span>
                <span className="text-slate-900 font-bold">{fixedCategory}</span>
              </>
            ) : (
              <span className="text-slate-900 font-bold">Marketplace</span>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200/60 text-emerald-800 text-xs font-bold mb-3 shadow-2xs">
                <span>{icon}</span>
                <span>Verified Direct-From-Farm</span>
              </div>
              <h1 className="text-3xl sm:text-4xl font-black text-slate-900 tracking-tight">
                {title}
              </h1>
              <p className="text-slate-500 text-sm sm:text-base mt-2 max-w-2xl leading-relaxed">
                {subtitle}
              </p>
            </div>

            <div className="flex items-center gap-3 self-start sm:self-auto shrink-0">
              <div className="px-4 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-center">
                <span className="block text-xl font-black text-slate-950">
                  {displayedProducts.length}
                </span>
                <span className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  Available
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Search, Filter, and Sort Controls */}
        <ProductFilters
          searchTerm={searchTerm}
          setSearchTerm={setSearchTerm}
          activeCategory={activeCategory}
          setActiveCategory={handleCategoryChange}
          sortBy={sortBy}
          setSortBy={setSortBy}
          inStockOnly={inStockOnly}
          setInStockOnly={setInStockOnly}
          totalResults={displayedProducts.length}
          showCategoryTabs={showCategoryTabs}
          onResetFilters={handleResetFilters}
        />

        {/* Product Grid / Empty / Error / Loading */}
        <ProductGrid
          products={displayedProducts}
          loading={loading}
          error={error}
          onRetry={fetchProducts}
          onResetFilters={handleResetFilters}
        />
      </main>
    </div>
  );
}
