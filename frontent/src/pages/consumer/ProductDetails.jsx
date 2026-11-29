import React, { useState, useEffect } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { getProductById } from "../../services/productService";
import { useCart } from "../../routes/CartContext";
import { resolveProductImage, categoryFallbacks } from "../../utils/productImageResolver";
import {
  ArrowLeft,
  ShoppingBag,
  ShieldCheck,
  CheckCircle2,
  MapPin,
  Calendar,
  Layers,
  Award,
  Plus,
  Minus,
  AlertCircle,
  Truck,
  Leaf
} from "lucide-react";

export default function ProductDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { addToCart } = useCart();

  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [selectedImage, setSelectedImage] = useState(0);
  const [addedMessage, setAddedMessage] = useState(false);
  const [imageError, setImageError] = useState(false);

  useEffect(() => {
    const fetchProduct = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await getProductById(id);
        setProduct(data);
      } catch (err) {
        console.error("Error fetching product details:", err);
        setError(err.response?.data?.message || "Failed to load produce details from server.");
      } finally {
        setLoading(false);
      }
    };

    if (id) {
      fetchProduct();
    }
  }, [id]);

  const handleAddToCart = () => {
    if (!product || product.stock <= 0) return;
    for (let i = 0; i < quantity; i++) {
      addToCart(product);
    }
    setAddedMessage(true);
    setTimeout(() => setAddedMessage(false), 2500);
  };

  const handleBuyNow = () => {
    handleAddToCart();
    navigate("/consumer/checkout");
  };

  // Loading State
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="flex flex-col items-center bg-white p-8 rounded-2xl border border-slate-200/80 shadow-xs max-w-sm w-full text-center">
          <div className="w-10 h-10 border-3 border-emerald-600 border-t-transparent rounded-full animate-spin mb-4" />
          <h3 className="text-base font-bold text-slate-900 mb-1">Loading Produce Details</h3>
          <p className="text-xs text-slate-500">Retrieving origin and harvest information...</p>
        </div>
      </div>
    );
  }

  // Error / Not Found State
  if (error || !product) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full text-center bg-white p-8 sm:p-10 rounded-2xl shadow-xs border border-slate-200/80">
          <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-bold text-slate-900 mb-2">Produce Unavailable</h2>
          <p className="text-slate-500 text-sm mb-6 leading-relaxed">
            {error || "The produce you requested could not be found or is no longer listed on the marketplace."}
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => navigate("/consumer/products")}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs"
            >
              <ArrowLeft className="w-4 h-4" /> Return to Marketplace
            </button>
            <button
              type="button"
              onClick={() => navigate("/consumer/home")}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all"
            >
              Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  const resolvedPrimary = resolveProductImage(product);
  const fallbackImg = categoryFallbacks[product.category] || categoryFallbacks.Other;
  const rawImages = Array.isArray(product.images) && product.images.length > 0 && !product.images[0].includes("photo-1540420773420-3366772f4999")
    ? product.images
    : [resolvedPrimary];
  const images = rawImages.length > 0 ? rawImages : [fallbackImg];

  const isOutOfStock = Number(product.stock) <= 0 || product.status === "sold_out";
  const farmerName = product.seller?.name || "Local Verified Producer";
  const isVerifiedSeller = !!product.seller?.isVerified;

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4 sm:px-6 lg:px-8 font-sans text-slate-900">
      <div className="max-w-6xl mx-auto">
        {/* Breadcrumb Navigation */}
        <div className="mb-6 flex items-center justify-between">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-emerald-700 transition-colors px-3 py-1.5 rounded-xl bg-white border border-slate-200/80 shadow-2xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back
          </button>
          <div className="flex items-center gap-2">
            <Link
              to={`/consumer/${(product.category || "").toLowerCase()}`}
              className="text-xs uppercase tracking-wider font-bold bg-emerald-50 text-emerald-800 border border-emerald-200/60 px-3 py-1 rounded-full hover:bg-emerald-100 transition-colors"
            >
              {product.category}
            </Link>
          </div>
        </div>

        {/* Main Product Card */}
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-12 p-6 sm:p-8 lg:p-10">
          {/* Left Column: Image Gallery */}
          <div className="flex flex-col gap-4">
            <div className="aspect-[4/3] sm:aspect-square rounded-xl overflow-hidden bg-slate-100 border border-slate-200/80 relative">
              <img
                src={imageError ? fallbackImg : (images[selectedImage] || resolvedPrimary)}
                alt={product.name}
                onError={() => setImageError(true)}
                className="w-full h-full object-cover"
              />

              {product.grade && (
                <span className="absolute top-4 left-4 bg-amber-500 text-white font-bold text-xs uppercase px-2.5 py-1 rounded-md shadow-xs">
                  Grade {product.grade}
                </span>
              )}

              {isOutOfStock ? (
                <span className="absolute top-4 right-4 bg-rose-600 text-white font-bold text-xs px-3 py-1 rounded-full shadow-xs uppercase tracking-wider">
                  Sold Out
                </span>
              ) : (
                <span className="absolute top-4 right-4 bg-emerald-600 text-white font-bold text-xs px-3 py-1 rounded-full shadow-xs">
                  In Stock ({product.stock} {product.unit || "kg"})
                </span>
              )}
            </div>

            {/* Thumbnail Row if multiple images */}
            {images.length > 1 && (
              <div className="flex gap-3 overflow-x-auto pb-1">
                {images.map((img, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSelectedImage(idx);
                      setImageError(false);
                    }}
                    className={`w-16 h-16 rounded-xl overflow-hidden border-2 shrink-0 transition-all ${
                      selectedImage === idx ? "border-emerald-600 ring-2 ring-emerald-500/20" : "border-slate-200 hover:border-slate-300"
                    }`}
                  >
                    <img src={img} alt="" className="w-full h-full object-cover" />
                  </button>
                ))}
              </div>
            )}

            {/* Quality & Delivery Assurance Pills */}
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center gap-2.5">
                <Leaf className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-700">100% Farm Fresh</span>
              </div>
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center gap-2.5">
                <Truck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-700">Direct From Harvest</span>
              </div>
            </div>
          </div>

          {/* Right Column: Produce Details & Actions */}
          <div className="flex flex-col justify-between gap-6">
            <div>
              {/* Product Header */}
              <div className="mb-4">
                <span className="text-xs font-bold text-emerald-700 tracking-wide uppercase">
                  {product.category}
                </span>
                <h1 className="text-2xl sm:text-3xl font-black text-slate-900 mt-1">
                  {product.name}
                </h1>
              </div>

              {/* Price Banner */}
              <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-100/80 mb-6 flex items-baseline gap-2">
                <span className="text-3xl font-black text-emerald-900">
                  ₹{Number(product.price).toLocaleString("en-IN")}
                </span>
                <span className="text-sm font-semibold text-emerald-700">
                  / {product.unit || "kg"}
                </span>
              </div>

              {/* Description */}
              <p className="text-sm text-slate-600 leading-relaxed mb-6">
                {product.description ||
                  `Pure, farm-harvested ${product.name}. Grown naturally using sustainable farming methods and delivered fresh to your doorstep.`}
              </p>

              {/* Product Metadata Attributes */}
              <div className="grid grid-cols-2 gap-3 mb-6">
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center gap-3">
                  <Award className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div>
                    <p className="text-[11px] text-slate-500 font-medium">Quality Grade</p>
                    <p className="text-xs font-bold text-slate-800">
                      {product.grade ? `Grade ${product.grade}` : "Standard Fresh"}
                    </p>
                  </div>
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center gap-3">
                  <MapPin className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div>
                    <p className="text-[11px] text-slate-500 font-medium">Origin</p>
                    <p className="text-xs font-bold text-slate-800">
                      {product.originState || "Local Verified Farm"}
                    </p>
                  </div>
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center gap-3">
                  <Calendar className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div>
                    <p className="text-[11px] text-slate-500 font-medium">Harvest Date</p>
                    <p className="text-xs font-bold text-slate-800">
                      {product.harvestDate
                        ? new Date(product.harvestDate).toLocaleDateString()
                        : "Fresh Today"}
                    </p>
                  </div>
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center gap-3">
                  <Layers className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div>
                    <p className="text-[11px] text-slate-500 font-medium">Stock Status</p>
                    <p className="text-xs font-bold text-slate-800">
                      {isOutOfStock ? "Out of Stock" : `${product.stock} ${product.unit || "kg"} left`}
                    </p>
                  </div>
                </div>
              </div>

              {/* Farmer / Producer Info */}
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200/80 mb-6 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Produced By</p>
                  <p className="text-sm font-bold text-slate-900 mt-0.5">{farmerName}</p>
                </div>
                {isVerifiedSeller && (
                  <span className="inline-flex items-center gap-1 bg-emerald-100 text-emerald-800 text-xs font-semibold px-2.5 py-1 rounded-full border border-emerald-200">
                    <ShieldCheck className="w-3.5 h-3.5" /> Verified
                  </span>
                )}
              </div>
            </div>

            {/* Purchase & Quantity Actions */}
            <div className="pt-4 border-t border-slate-100">
              {!isOutOfStock && (
                <div className="flex items-center gap-4 mb-4">
                  <span className="text-xs font-bold text-slate-700">Quantity:</span>
                  <div className="flex items-center border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
                    <button
                      type="button"
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      disabled={quantity <= 1}
                      aria-label="Decrease quantity"
                      className="px-3 py-2 hover:bg-slate-200 text-slate-700 disabled:opacity-40 transition-colors"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-4 py-2 font-bold text-slate-800 text-xs min-w-[36px] text-center">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => setQuantity((q) => Math.min(product.stock, q + 1))}
                      disabled={quantity >= product.stock}
                      aria-label="Increase quantity"
                      className="px-3 py-2 hover:bg-slate-200 text-slate-700 disabled:opacity-40 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <span className="text-xs text-slate-500 font-medium">
                    Max: {product.stock} {product.unit || "kg"}
                  </span>
                </div>
              )}

              {addedMessage && (
                <div className="mb-3 p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-center text-xs font-bold flex items-center justify-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Added {quantity} {product.unit || "kg"} to your basket!
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={handleAddToCart}
                  disabled={isOutOfStock}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl border border-emerald-600 text-emerald-800 font-bold hover:bg-emerald-50 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-xs"
                >
                  <ShoppingBag className="w-4 h-4" /> Add to Cart
                </button>
                <button
                  type="button"
                  onClick={handleBuyNow}
                  disabled={isOutOfStock}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 disabled:cursor-not-allowed transition-all text-xs shadow-xs"
                >
                  Buy Now • ₹{Number(product.price * quantity).toLocaleString("en-IN")}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
