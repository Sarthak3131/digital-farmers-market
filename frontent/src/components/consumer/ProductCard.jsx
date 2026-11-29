import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ShoppingBag, Check, ShieldCheck, AlertCircle, Sparkles } from 'lucide-react';
import { useCart } from '../../routes/CartContext';
import { resolveProductImage, categoryFallbacks } from '../../utils/productImageResolver';

export default function ProductCard({ product }) {
  const { addToCart } = useCart();
  const navigate = useNavigate();
  const [isAdding, setIsAdding] = useState(false);
  const [imageError, setImageError] = useState(false);

  if (!product) return null;

  const productId = product._id || product.id;
  const isOutOfStock = Number(product.stock) <= 0 || product.status === 'sold_out';
  const isLowStock = !isOutOfStock && Number(product.stock) > 0 && Number(product.stock) <= 5;

  const primaryImage = resolveProductImage(product);
  const fallbackImage = categoryFallbacks[product.category] || categoryFallbacks.Other;

  const handleAddToCart = (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (isOutOfStock || isAdding) return;

    addToCart(product);
    setIsAdding(true);
    setTimeout(() => {
      setIsAdding(false);
    }, 1200);
  };

  const farmerName = product.seller?.name || 'Local Farm Partner';
  const isVerifiedSeller = !!product.seller?.isVerified;

  return (
    <article
      tabIndex={0}
      role="region"
      aria-label={`${product.name}, priced at ₹${product.price} per ${product.unit || 'kg'}`}
      onClick={() => navigate(`/consumer/product/${productId}`)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') navigate(`/consumer/product/${productId}`);
      }}
      className="group relative flex flex-col bg-white rounded-2xl border border-slate-200/80 shadow-sm hover:shadow-md hover:border-emerald-500/40 transition-all duration-200 overflow-hidden cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
    >
      {/* Top Image Showcase */}
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
        <img
          src={imageError ? fallbackImage : primaryImage}
          alt={product.name}
          loading="lazy"
          onError={() => setImageError(true)}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
        />

        {/* Category Pill */}
        <span className="absolute top-3 left-3 px-2.5 py-1 text-xs font-semibold rounded-full bg-white/90 text-slate-700 backdrop-blur-md shadow-xs border border-slate-200/50">
          {product.category || 'Produce'}
        </span>

        {/* Grade Badge if present */}
        {product.grade && (
          <span className="absolute top-3 right-3 px-2 py-0.5 text-[11px] font-bold rounded-md bg-amber-500 text-white shadow-xs">
            Grade {product.grade}
          </span>
        )}

        {/* Stock Status Pill */}
        {isOutOfStock ? (
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-3">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-rose-600 text-white text-xs font-bold uppercase tracking-wider shadow-sm">
              <AlertCircle className="w-3.5 h-3.5" /> Out of Stock
            </span>
          </div>
        ) : isLowStock ? (
          <span className="absolute bottom-3 left-3 px-2.5 py-0.5 text-[11px] font-bold rounded-full bg-amber-50 text-amber-700 border border-amber-200/80 shadow-xs">
            Only {product.stock} left
          </span>
        ) : null}
      </div>

      {/* Card Body */}
      <div className="flex flex-col flex-1 p-4.5 justify-between gap-3">
        <div>
          {/* Seller / Farmer Line */}
          <div className="flex items-center gap-1.5 text-xs text-slate-500 font-medium mb-1 truncate">
            <span className="truncate">{farmerName}</span>
            {isVerifiedSeller && (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" title="Verified Producer" />
            )}
          </div>

          {/* Product Title */}
          <h3 className="text-base font-bold text-slate-900 group-hover:text-emerald-700 transition-colors line-clamp-1">
            {product.name}
          </h3>

          {/* Optional Short Description */}
          {product.description && (
            <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
              {product.description}
            </p>
          )}
        </div>

        {/* Pricing and Action Footer */}
        <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3 mt-auto">
          <div className="flex flex-col">
            <div className="flex items-baseline gap-1">
              <span className="text-lg font-black text-slate-900">
                ₹{Number(product.price).toLocaleString('en-IN')}
              </span>
              <span className="text-xs font-medium text-slate-500">
                /{product.unit || 'kg'}
              </span>
            </div>
            {!isOutOfStock && product.stock !== undefined && (
              <span className="text-[11px] text-emerald-700 font-medium">
                In stock ({product.stock} {product.unit || 'kg'})
              </span>
            )}
          </div>

          {/* Add to Cart Button */}
          <button
            type="button"
            disabled={isOutOfStock || isAdding}
            onClick={handleAddToCart}
            aria-label={isOutOfStock ? `${product.name} is out of stock` : `Add ${product.name} to cart`}
            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-all shadow-xs ${
              isOutOfStock
                ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                : isAdding
                ? 'bg-emerald-600 text-white shadow-emerald-500/20'
                : 'bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white shadow-emerald-600/15'
            }`}
          >
            {isAdding ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Added</span>
              </>
            ) : (
              <>
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>Add</span>
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
