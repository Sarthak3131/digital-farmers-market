import React, { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Search, Filter, ShoppingCart, Star, Layers, Check } from "lucide-react";
import { useCart } from "../../routes/CartContext";
import productService from "../../services/productService";
import { resolveProductImage } from "../../utils/productImageResolver";

const CATEGORIES = [
  "All",
  "Vegetables",
  "Fruits",
  "Dairy",
  "Grains",
  "Organic",
  "Seeds",
  "Spices",
  "Herbs",
  "Exotic"
];

export default function AllProducts() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToCart } = useCart();

  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeCategory, setActiveCategory] = useState(searchParams.get("category") || "All");
  const [searchTerm, setSearchTerm] = useState(searchParams.get("search") || "");
  const [sortBy, setSortBy] = useState("newest");
  const [addedItem, setAddedItem] = useState(null);

  useEffect(() => {
    const fetchCatalog = async () => {
      try {
        setLoading(true);
        const params = {};
        if (activeCategory !== "All") params.category = activeCategory;
        if (searchTerm.trim()) params.search = searchTerm.trim();
        if (sortBy === "price_asc") params.sort = "price_asc";
        else if (sortBy === "price_desc") params.sort = "price_desc";
        else if (sortBy === "rating") params.sort = "rating";

        const data = await productService.getProducts(params);
        // Defensive filtering to exclude any test fixtures
        const cleanData = (Array.isArray(data) ? data : []).filter(
          item => !/^(STEP-|SEC-|TEST-)/i.test(item.name) && !item.isTest
        );
        setProducts(cleanData);
      } catch (err) {
        console.error("Failed to load catalog:", err);
      } finally {
        setLoading(false);
      }
    };

    fetchCatalog();
  }, [activeCategory, searchTerm, sortBy]);

  const handleCategorySelect = (cat) => {
    setActiveCategory(cat);
    if (cat === "All") {
      searchParams.delete("category");
    } else {
      searchParams.set("category", cat);
    }
    setSearchParams(searchParams);
  };

  const handleAdd = (item) => {
    addToCart(item);
    setAddedItem(item._id || item.id);
    setTimeout(() => setAddedItem(null), 1500);
  };

  return (
    <div className="min-h-screen bg-[#0f172a] text-white font-sans pb-24 selection:bg-emerald-500 selection:text-white">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-0 right-1/4 w-[600px] h-[600px] bg-emerald-500/10 rounded-full blur-[140px]"></div>
        <div className="absolute bottom-10 left-1/4 w-[500px] h-[500px] bg-blue-500/10 rounded-full blur-[140px]"></div>
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Navigation Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8 border-b border-white/10 pb-6">
          <div className="flex items-center gap-4">
            <button
              onClick={() => navigate("/consumer/home")}
              className="p-3 bg-white/5 hover:bg-white/10 rounded-2xl border border-white/10 text-emerald-400 transition-all hover:scale-105 active:scale-95 shadow-lg"
              title="Back to Home"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div>
              <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-white flex items-center gap-2">
                <span>🌱</span> Produce Marketplace
              </h1>
              <p className="text-gray-400 text-sm mt-0.5">
                Browse verified fresh crops and products directly from farmers.
              </p>
            </div>
          </div>

          {/* Search & Sort Controls */}
          <div className="flex flex-col sm:flex-row gap-3 w-full md:w-auto">
            <div className="relative flex-1 sm:w-80">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder="Search produce (e.g. Tomato, Honey)..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-11 pr-4 py-2.5 bg-white/5 border border-white/10 rounded-2xl text-sm text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500 transition-all"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="px-4 py-2.5 bg-[#1e293b] border border-white/10 rounded-2xl text-sm text-gray-300 focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="newest">Newest First</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="rating">Top Rated</option>
            </select>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div className="flex gap-2 overflow-x-auto pb-4 mb-8 scrollbar-none">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => handleCategorySelect(cat)}
              className={`px-5 py-2.5 rounded-2xl text-sm font-bold whitespace-nowrap transition-all duration-200 border ${
                activeCategory === cat
                  ? "bg-emerald-500 text-black border-emerald-400 shadow-lg shadow-emerald-500/20 scale-105"
                  : "bg-white/5 text-gray-300 border-white/10 hover:bg-white/10 hover:text-white"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Catalog Content */}
        {loading ? (
          <div className="py-24 flex flex-col items-center justify-center gap-4">
            <div className="w-12 h-12 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin"></div>
            <p className="text-gray-400 text-sm animate-pulse">Loading fresh farm produce...</p>
          </div>
        ) : products.length === 0 ? (
          <div className="py-20 text-center bg-white/5 border border-white/10 rounded-3xl p-12">
            <Layers className="w-16 h-16 text-gray-500 mx-auto mb-4" />
            <h3 className="text-xl font-bold text-white mb-2">No produce found</h3>
            <p className="text-gray-400 text-sm max-w-md mx-auto mb-6">
              {searchTerm
                ? `No products matched "${searchTerm}" in category "${activeCategory}".`
                : `No products currently available under "${activeCategory}".`}
            </p>
            <button
              onClick={() => { setActiveCategory("All"); setSearchTerm(""); }}
              className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-sm rounded-xl transition-all"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
            {products.map((item) => {
              const imageSrc = resolveProductImage(item);
              const isAdded = addedItem === (item._id || item.id);
              const isOutOfStock = item.stock <= 0 || item.status === "sold_out";

              return (
                <div
                  key={item._id || item.id}
                  className="bg-white/5 border border-white/10 rounded-3xl p-4 shadow-xl hover:shadow-2xl hover:-translate-y-1.5 transition-all duration-300 flex flex-col justify-between group"
                >
                  <div>
                    {/* Produce Image Card */}
                    <div
                      onClick={() => navigate(`/consumer/product/${item._id || item.id}`)}
                      className="relative h-52 rounded-2xl overflow-hidden mb-4 bg-slate-800 cursor-pointer"
                    >
                      <img
                        src={imageSrc}
                        alt={item.name}
                        loading="lazy"
                        onError={(e) => {
                          e.target.onerror = null;
                          e.target.src = resolveProductImage({ ...item, images: [] });
                        }}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />
                      <div className="absolute top-3 left-3 bg-black/60 backdrop-blur-md px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider text-emerald-400 border border-white/10">
                        {item.category}
                      </div>
                      <div className="absolute top-3 right-3 bg-black/60 backdrop-blur-md px-2.5 py-1 rounded-full flex items-center gap-1 text-[11px] font-bold text-amber-300 border border-white/10">
                        <Star className="w-3 h-3 fill-current" />
                        <span>{item.rating || 4.8}</span>
                      </div>
                      {isOutOfStock && (
                        <div className="absolute inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center">
                          <span className="bg-red-500/90 text-white text-xs font-bold px-3 py-1.5 rounded-full uppercase tracking-wider">
                            Sold Out
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Produce Info */}
                    <div className="px-1">
                      <h3
                        onClick={() => navigate(`/consumer/product/${item._id || item.id}`)}
                        className="text-base font-bold text-white mb-1 line-clamp-1 hover:text-emerald-400 transition-colors cursor-pointer"
                        title={item.name}
                      >
                        {item.name}
                      </h3>
                      <p className="text-gray-400 text-xs mb-3 flex items-center justify-between">
                        <span>{item.seller?.name || "Verified Local Farmer"}</span>
                        {item.stock > 0 && item.stock < 10 && (
                          <span className="text-amber-400 text-[10px] font-semibold">Low Stock ({item.stock})</span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Pricing and Action */}
                  <div className="pt-3 border-t border-white/5 flex items-center justify-between px-1">
                    <div className="flex items-baseline gap-1">
                      <span className="text-xl font-black text-emerald-400">₹{item.price}</span>
                      <span className="text-xs text-gray-400">/ {item.unit || "kg"}</span>
                    </div>

                    <button
                      onClick={() => handleAdd(item)}
                      disabled={isOutOfStock}
                      className={`p-2.5 rounded-xl font-bold text-xs transition-all flex items-center gap-1.5 ${
                        isOutOfStock
                          ? "bg-gray-700 text-gray-500 cursor-not-allowed"
                          : isAdded
                          ? "bg-emerald-500 text-black scale-105"
                          : "bg-white/10 hover:bg-emerald-500 text-white hover:text-black active:scale-95"
                      }`}
                      title={isOutOfStock ? "Out of stock" : "Add to Cart"}
                    >
                      {isAdded ? (
                        <>
                          <Check className="w-4 h-4" /> Added
                        </>
                      ) : (
                        <ShoppingCart className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
