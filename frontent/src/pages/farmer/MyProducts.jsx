import React, { useState, useEffect, useMemo } from "react";
import productService from "../../services/productService";
import bidService from "../../services/bidService";
import { resolveProductImage, getDefaultProduceWebUrl } from "../../utils/productImageResolver";
import {
  Package,
  Plus,
  Search,
  Filter,
  Trash2,
  Edit3,
  X,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Tag,
  ShoppingBag,
  Gavel,
  RefreshCw,
  Clock,
  Check,
} from "lucide-react";

const CATEGORIES = [
  "Vegetables",
  "Fruits",
  "Grains",
  "Dairy",
  "Organic",
  "Seeds",
  "Spices",
  "Herbs",
  "Exotic",
  "Other",
];

const UNITS = ["kg", "bunch", "dozen", "packet", "liter", "box", "pc"];
const GRADES = ["A+", "A", "B", "Organic", "Export Quality"];

export default function MyProducts() {
  const [activeTab, setActiveTab] = useState("direct"); // "direct" | "auctions"
  const [products, setProducts] = useState([]);
  const [auctions, setAuctions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successToast, setSuccessToast] = useState(null);

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [statusFilter, setStatusFilter] = useState("all");

  // Add Modal State
  const [showAddModal, setShowAddModal] = useState(false);
  const [addFormData, setAddFormData] = useState({
    name: "",
    category: "Vegetables",
    price: "",
    stock: "50",
    unit: "kg",
    grade: "A",
    description: "",
    image: "",
  });
  const [addFormErrors, setAddFormErrors] = useState({});
  const [addApiError, setAddApiError] = useState("");
  const [submittingAdd, setSubmittingAdd] = useState(false);

  // Edit Modal State
  const [editingProduct, setEditingProduct] = useState(null);
  const [editFormData, setEditFormData] = useState({
    name: "",
    category: "Vegetables",
    price: "",
    stock: "50",
    unit: "kg",
    grade: "A",
    description: "",
    image: "",
  });
  const [editFormErrors, setEditFormErrors] = useState({});
  const [editApiError, setEditApiError] = useState("");
  const [submittingEdit, setSubmittingEdit] = useState(false);

  // Delete Modal State (Accessible Confirmation Dialog - NO window.confirm)
  const [deletingProduct, setDeletingProduct] = useState(null);
  const [deleteApiError, setDeleteApiError] = useState("");
  const [submittingDelete, setSubmittingDelete] = useState(false);

  // Quick Stock Updating Map (id -> boolean)
  const [updatingStockMap, setUpdatingStockMap] = useState({});

  const showToast = (message) => {
    setSuccessToast(message);
    setTimeout(() => {
      setSuccessToast(null);
    }, 3500);
  };

  const fetchInventory = async () => {
    setLoading(true);
    setError(null);
    try {
      const token = localStorage.getItem("token");
      if (!token) {
        setError("Please sign in as a farmer to manage your produce inventory.");
        setLoading(false);
        return;
      }

      const [prodsRes, aucsRes] = await Promise.allSettled([
        productService.getMyProducts(token),
        bidService.getSellerAuctions(token),
      ]);

      if (prodsRes.status === "fulfilled" && Array.isArray(prodsRes.value)) {
        setProducts(prodsRes.value);
      } else if (prodsRes.status === "rejected") {
        throw prodsRes.reason;
      }

      if (aucsRes.status === "fulfilled" && Array.isArray(aucsRes.value)) {
        setAuctions(aucsRes.value);
      }
    } catch (err) {
      console.error("Failed to fetch inventory:", err);
      setError(
        err.response?.data?.message || err.message || "Unable to load inventory. Please check your connection."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInventory();
  }, []);

  // Filtered Products
  const filteredProducts = useMemo(() => {
    return products.filter((item) => {
      // 1. Search Query
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        item.name?.toLowerCase().includes(q) ||
        item.description?.toLowerCase().includes(q) ||
        item.category?.toLowerCase().includes(q);

      // 2. Category Filter
      const matchesCategory =
        selectedCategory === "All" ||
        item.category?.toLowerCase() === selectedCategory.toLowerCase();

      // 3. Status Filter
      let matchesStatus = true;
      if (statusFilter === "available") {
        matchesStatus = (item.stock || 0) >= 10;
      } else if (statusFilter === "low_stock") {
        matchesStatus = (item.stock || 0) > 0 && (item.stock || 0) < 10;
      } else if (statusFilter === "sold_out") {
        matchesStatus = (item.stock || 0) <= 0;
      }

      return matchesSearch && matchesCategory && matchesStatus;
    });
  }, [products, searchQuery, selectedCategory, statusFilter]);

  // Handle Quick Stock Adjust (+ / -)
  const handleStockDelta = async (product, delta) => {
    const currentStock = Number(product.stock) || 0;
    const newStock = Math.max(0, currentStock + delta);
    if (newStock === currentStock) return;

    setUpdatingStockMap((prev) => ({ ...prev, [product._id]: true }));
    try {
      const token = localStorage.getItem("token");
      const updated = await productService.updateProduct(
        product._id,
        { stock: newStock },
        token
      );

      setProducts((prev) =>
        prev.map((p) => (p._id === product._id ? { ...p, stock: updated.stock, status: updated.status } : p))
      );
      showToast(`Stock for ${product.name} updated to ${newStock} ${product.unit}.`);
    } catch (err) {
      console.error("Stock update error:", err);
      alert(err.response?.data?.message || "Failed to update stock");
    } finally {
      setUpdatingStockMap((prev) => ({ ...prev, [product._id]: false }));
    }
  };

  // --- ADD PRODUCT LOGIC ---
  const handleOpenAddModal = () => {
    setAddFormData({
      name: "",
      category: "Vegetables",
      price: "",
      stock: "50",
      unit: "kg",
      grade: "A",
      description: "",
      image: "",
    });
    setAddFormErrors({});
    setAddApiError("");
    setShowAddModal(true);
  };

  const validateAddForm = () => {
    const errors = {};
    if (!addFormData.name || !addFormData.name.trim()) {
      errors.name = "Produce name is required";
    }
    const numPrice = Number(addFormData.price);
    if (!addFormData.price || isNaN(numPrice) || numPrice <= 0) {
      errors.price = "Enter a valid price greater than 0";
    }
    const numStock = Number(addFormData.stock);
    if (addFormData.stock === "" || isNaN(numStock) || numStock < 0) {
      errors.stock = "Enter valid stock of 0 or greater";
    }
    setAddFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleCreateProduct = async (e) => {
    e.preventDefault();
    if (!validateAddForm()) return;

    setSubmittingAdd(true);
    setAddApiError("");

    try {
      const token = localStorage.getItem("token");
      const chosenImage = addFormData.image?.trim()
        ? addFormData.image.trim()
        : getDefaultProduceWebUrl({ name: addFormData.name, category: addFormData.category });

      const payload = {
        name: addFormData.name.trim(),
        category: addFormData.category,
        price: Number(addFormData.price),
        stock: Number(addFormData.stock),
        unit: addFormData.unit,
        grade: addFormData.grade,
        description: addFormData.description.trim(),
        images: [chosenImage],
      };

      const created = await productService.createProduct(payload, token);
      setProducts((prev) => [created, ...prev]);
      setShowAddModal(false);
      showToast(`"${created.name}" published to the marketplace successfully.`);
    } catch (err) {
      console.error("Create product failed:", err);
      setAddApiError(err.response?.data?.message || err.message || "Failed to create produce listing.");
    } finally {
      setSubmittingAdd(false);
    }
  };

  // --- EDIT PRODUCT LOGIC ---
  const handleOpenEditModal = (product) => {
    setEditingProduct(product);
    setEditFormData({
      name: product.name || "",
      category: product.category || "Vegetables",
      price: product.price?.toString() || "",
      stock: product.stock !== undefined ? product.stock.toString() : "50",
      unit: product.unit || "kg",
      grade: product.grade || "A",
      description: product.description || "",
      image: (product.images && product.images[0]) || product.image || "",
    });
    setEditFormErrors({});
    setEditApiError("");
  };

  const validateEditForm = () => {
    const errors = {};
    if (!editFormData.name || !editFormData.name.trim()) {
      errors.name = "Produce name is required";
    }
    const numPrice = Number(editFormData.price);
    if (!editFormData.price || isNaN(numPrice) || numPrice <= 0) {
      errors.price = "Enter a valid price greater than 0";
    }
    const numStock = Number(editFormData.stock);
    if (editFormData.stock === "" || isNaN(numStock) || numStock < 0) {
      errors.stock = "Enter valid stock of 0 or greater";
    }
    setEditFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleUpdateProduct = async (e) => {
    e.preventDefault();
    if (!validateEditForm()) return;
    if (!editingProduct) return;

    setSubmittingEdit(true);
    setEditApiError("");

    try {
      const token = localStorage.getItem("token");
      const chosenImage = editFormData.image?.trim()
        ? editFormData.image.trim()
        : editingProduct.images?.[0] || getDefaultProduceWebUrl({ name: editFormData.name, category: editFormData.category });

      const payload = {
        name: editFormData.name.trim(),
        category: editFormData.category,
        price: Number(editFormData.price),
        stock: Number(editFormData.stock),
        unit: editFormData.unit,
        grade: editFormData.grade,
        description: editFormData.description.trim(),
        images: [chosenImage],
      };

      const updated = await productService.updateProduct(editingProduct._id, payload, token);
      setProducts((prev) => prev.map((p) => (p._id === editingProduct._id ? updated : p)));
      setEditingProduct(null);
      showToast(`Listing for "${updated.name}" updated successfully.`);
    } catch (err) {
      console.error("Update product failed:", err);
      setEditApiError(err.response?.data?.message || err.message || "Failed to update produce listing.");
    } finally {
      setSubmittingEdit(false);
    }
  };

  // --- DELETE PRODUCT LOGIC (Confirmation Modal) ---
  const handleOpenDeleteModal = (product) => {
    setDeletingProduct(product);
    setDeleteApiError("");
  };

  const handleConfirmDelete = async () => {
    if (!deletingProduct) return;

    setSubmittingDelete(true);
    setDeleteApiError("");

    try {
      const token = localStorage.getItem("token");
      await productService.deleteProduct(deletingProduct._id, token);
      setProducts((prev) => prev.filter((p) => p._id !== deletingProduct._id));
      showToast(`"${deletingProduct.name}" removed from marketplace inventory.`);
      setDeletingProduct(null);
    } catch (err) {
      console.error("Delete product failed:", err);
      setDeleteApiError(
        err.response?.data?.message || err.message || "Failed to delete product. It may be part of an active order or auction."
      );
    } finally {
      setSubmittingDelete(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 font-sans text-slate-800 max-w-7xl mx-auto space-y-6">
      {/* Toast Notification */}
      {successToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-900 text-white px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border border-emerald-700 animate-in fade-in slide-in-from-bottom-4 duration-300">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-sm font-semibold">{successToast}</span>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-gradient-to-r from-emerald-800 to-teal-900 rounded-3xl p-6 sm:p-8 text-white shadow-xl relative overflow-hidden">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <span className="text-emerald-300 font-bold text-xs uppercase tracking-wider bg-emerald-700/50 px-3 py-1 rounded-full border border-emerald-600/40 inline-block mb-3">
              Farm Produce Catalog
            </span>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-3">
              <Package className="w-8 h-8 text-emerald-400 shrink-0" />
              Produce Inventory Management
            </h1>
            <p className="text-emerald-100/80 text-sm mt-1 max-w-2xl">
              Publish direct produce listings, monitor stock levels, update prices, and manage active auction lots.
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={handleOpenAddModal}
              className="bg-white hover:bg-emerald-50 text-emerald-900 px-5 py-3 rounded-2xl font-bold flex items-center gap-2 shadow-lg hover:shadow-xl transition-all active:scale-95 text-sm"
            >
              <Plus className="w-5 h-5 text-emerald-600" />
              Add New Produce
            </button>
          </div>
        </div>
        <div className="absolute right-0 bottom-0 opacity-10 transform translate-x-12 translate-y-12 pointer-events-none">
          <Package className="w-64 h-64 text-white" />
        </div>
      </div>

      {/* Error Alert with Retry */}
      {error && (
        <div className="p-4 bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl flex items-center justify-between text-sm">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={fetchInventory}
            className="px-3 py-1.5 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-xl font-bold text-xs transition-colors flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* Primary Tabs */}
      <div className="flex border-b border-slate-200 gap-6">
        <button
          onClick={() => setActiveTab("direct")}
          className={`pb-3 font-bold text-sm flex items-center gap-2 border-b-2 transition-all cursor-pointer ${
            activeTab === "direct"
              ? "border-emerald-600 text-emerald-700"
              : "border-transparent text-slate-400 hover:text-slate-600"
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          Marketplace Produce ({products.length})
        </button>
        <button
          onClick={() => setActiveTab("auctions")}
          className={`pb-3 font-bold text-sm flex items-center gap-2 border-b-2 transition-all cursor-pointer ${
            activeTab === "auctions"
              ? "border-emerald-600 text-emerald-700"
              : "border-transparent text-slate-400 hover:text-slate-600"
          }`}
        >
          <Gavel className="w-4 h-4" />
          Auction Lots ({auctions.length})
        </button>
      </div>

      {/* Tab: Direct Marketplace Produce */}
      {activeTab === "direct" && (
        <div className="space-y-6">
          {/* Search & Filter Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search produce by name, category or description..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Filter Dropdowns */}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-400 shrink-0" />
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="py-2.5 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  <option value="All">All Categories</option>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="py-2.5 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              >
                <option value="all">All Availability</option>
                <option value="available">In Stock (10+)</option>
                <option value="low_stock">Low Stock (1-9)</option>
                <option value="sold_out">Sold Out (0)</option>
              </select>
            </div>
          </div>

          {/* Product Grid / Loading / Empty States */}
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4 animate-pulse">
                  <div className="h-44 bg-slate-200 rounded-2xl"></div>
                  <div className="h-6 bg-slate-200 rounded w-2/3"></div>
                  <div className="h-4 bg-slate-100 rounded w-1/3"></div>
                  <div className="h-10 bg-slate-100 rounded-xl"></div>
                </div>
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="bg-white rounded-3xl border border-dashed border-slate-300 p-12 text-center space-y-4">
              <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center mx-auto text-slate-400">
                <Package className="w-8 h-8" />
              </div>
              <h3 className="text-lg font-black text-slate-900">
                {products.length === 0 ? "No Produce Listed Yet" : "No Produce Matches Filters"}
              </h3>
              <p className="text-slate-500 text-sm max-w-md mx-auto">
                {products.length === 0
                  ? "Start by publishing your first harvested crop to connect directly with consumers across the platform."
                  : "Try clearing your search query or adjusting the category and availability filters."}
              </p>
              {products.length === 0 ? (
                <button
                  onClick={handleOpenAddModal}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-5 py-2.5 rounded-xl text-sm transition-all shadow-md inline-flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Add Produce Now
                </button>
              ) : (
                <button
                  onClick={() => {
                    setSearchQuery("");
                    setSelectedCategory("All");
                    setStatusFilter("all");
                  }}
                  className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-4 py-2 rounded-xl text-xs transition"
                >
                  Clear All Filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredProducts.map((item) => {
                const stockNum = Number(item.stock) || 0;
                const isOut = stockNum <= 0;
                const isLow = stockNum > 0 && stockNum < 10;
                const isUpdatingStock = !!updatingStockMap[item._id];

                return (
                  <div
                    key={item._id}
                    className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs hover:shadow-md transition-all flex flex-col justify-between group"
                  >
                    <div>
                      {/* Image Banner */}
                      <div className="relative h-48 bg-slate-100 overflow-hidden">
                        <img
                          src={resolveProductImage(item)}
                          alt={item.name}
                          loading="lazy"
                          onError={(e) => {
                            e.target.src = resolveProductImage({ name: item.name, category: item.category, images: [] });
                          }}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                        />
                        <span className="absolute top-3 left-3 bg-slate-900/70 backdrop-blur-md text-white text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 shadow-sm">
                          <Tag className="w-3 h-3 text-emerald-400" />
                          {item.category}
                        </span>
                        <span
                          className={`absolute top-3 right-3 text-[11px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full border shadow-xs ${
                            isOut
                              ? "bg-rose-50 text-rose-700 border-rose-200"
                              : isLow
                              ? "bg-amber-50 text-amber-700 border-amber-200"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200"
                          }`}
                        >
                          {isOut ? "Sold Out" : isLow ? "Low Stock" : "In Stock"}
                        </span>
                      </div>

                      {/* Content */}
                      <div className="p-5">
                        <div className="flex items-start justify-between gap-3 mb-1.5">
                          <h3 className="font-black text-slate-900 text-lg leading-tight group-hover:text-emerald-700 transition-colors">
                            {item.name}
                          </h3>
                          <span className="text-xl font-black text-slate-900 shrink-0">
                            ₹{item.price}
                          </span>
                        </div>
                        <p className="text-xs font-bold text-slate-500 mb-2">
                          Per {item.unit || "kg"} • Grade {item.grade || "A"}
                        </p>
                        {item.description && (
                          <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed mb-4">
                            {item.description}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Footer Controls */}
                    <div className="p-5 pt-0 space-y-3">
                      {/* Stock Stepper */}
                      <div className="p-2.5 bg-slate-50 rounded-2xl border border-slate-200 flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-500">Live Inventory:</span>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleStockDelta(item, -5)}
                            disabled={stockNum <= 0 || isUpdatingStock}
                            className="w-7 h-7 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700 flex items-center justify-center font-black text-sm shadow-2xs transition active:scale-95"
                            title="Decrease by 5"
                          >
                            -
                          </button>
                          <span className="text-sm font-black text-slate-900 min-w-14 text-center">
                            {isUpdatingStock ? "..." : `${stockNum} ${item.unit || "kg"}`}
                          </span>
                          <button
                            onClick={() => handleStockDelta(item, 5)}
                            disabled={isUpdatingStock}
                            className="w-7 h-7 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700 flex items-center justify-center font-black text-sm shadow-2xs transition active:scale-95"
                            title="Increase by 5"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {/* Action Buttons */}
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() => handleOpenEditModal(item)}
                          className="flex-1 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5 text-slate-500" />
                          Edit Details
                        </button>
                        <button
                          onClick={() => handleOpenDeleteModal(item)}
                          className="py-2 px-3 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer border border-rose-100"
                          title="Remove Produce"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab: Auction Lots */}
      {activeTab === "auctions" && (
        <div className="space-y-6">
          {auctions.length === 0 ? (
            <div className="bg-white rounded-3xl border border-dashed border-slate-300 p-12 text-center space-y-3">
              <Gavel className="w-12 h-12 text-slate-300 mx-auto" />
              <h3 className="text-lg font-bold text-slate-700">No Active Auction Lots</h3>
              <p className="text-slate-400 text-sm max-w-sm mx-auto">
                You do not have any produce lots currently registered in the live auction room.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {auctions.map((auction) => {
                const isEnded = new Date(auction.endTime) < new Date();
                const isSold = isEnded && auction.highestBidder;

                return (
                  <div
                    key={auction._id}
                    className="bg-white rounded-3xl shadow-xs border border-slate-200 overflow-hidden relative p-6 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-4">
                        <span className="text-xs font-bold text-slate-500 bg-slate-100 px-3 py-1 rounded-full">
                          Auction #{auction._id.slice(-6).toUpperCase()}
                        </span>
                        {isSold ? (
                          <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> Sold
                          </span>
                        ) : (
                          <span className="bg-blue-50 text-blue-700 border border-blue-200 px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1">
                            <Clock className="w-3 h-3" /> Active
                          </span>
                        )}
                      </div>

                      <h3 className="text-lg font-black text-slate-900 mb-1">
                        {auction.product?.name || "Auction Lot"}
                      </h3>
                      <p className="text-xs font-bold text-slate-500 mb-4">
                        {auction.product?.quantity || 1} {auction.product?.unit || "kg"} • Grade {auction.product?.grade || "A"}
                      </p>

                      <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 mb-4">
                        <div className="flex justify-between items-baseline mb-1">
                          <span className="text-slate-400 text-[11px] font-bold uppercase tracking-wider">
                            Current Bid
                          </span>
                          <span className="text-2xl font-black text-emerald-700">
                            ₹{auction.currentPrice}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          Starting Price: ₹{auction.startingPrice}
                        </p>
                      </div>
                    </div>

                    <div className="text-xs text-slate-500 border-t border-slate-100 pt-3">
                      Ends on: {new Date(auction.endTime).toLocaleDateString()} at{" "}
                      {new Date(auction.endTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* ADD PRODUCE MODAL                                                         */}
      {/* ========================================================================= */}
      {showAddModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-6">
              <h2 className="text-xl font-black text-slate-900 flex items-center gap-2">
                <Plus className="w-5 h-5 text-emerald-600" />
                Add Fresh Produce Listing
              </h2>
              <button
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition"
                aria-label="Close add modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {addApiError && (
              <div className="mb-5 p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-xs flex items-center gap-2.5">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                <span>{addApiError}</span>
              </div>
            )}

            <form onSubmit={handleCreateProduct} className="space-y-4">
              {/* Product Name */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Produce Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. Organic Alphonso Mangoes"
                  value={addFormData.name}
                  onChange={(e) => setAddFormData((p) => ({ ...p, name: e.target.value }))}
                  className={`w-full px-4 py-2.5 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                    addFormErrors.name
                      ? "border-rose-300 focus:ring-rose-200 bg-rose-50/20"
                      : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                  }`}
                />
                {addFormErrors.name && (
                  <p className="text-rose-600 text-xs font-bold mt-1">{addFormErrors.name}</p>
                )}
              </div>

              {/* Category & Grade */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Category *</label>
                  <select
                    value={addFormData.category}
                    onChange={(e) => setAddFormData((p) => ({ ...p, category: e.target.value }))}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Quality Grade</label>
                  <select
                    value={addFormData.grade}
                    onChange={(e) => setAddFormData((p) => ({ ...p, grade: e.target.value }))}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {GRADES.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Price, Stock & Unit */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Price (₹) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    placeholder="40"
                    value={addFormData.price}
                    onChange={(e) => setAddFormData((p) => ({ ...p, price: e.target.value }))}
                    className={`w-full px-3.5 py-2.5 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                      addFormErrors.price
                        ? "border-rose-300 focus:ring-rose-200"
                        : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                    }`}
                  />
                  {addFormErrors.price && (
                    <p className="text-rose-600 text-xs mt-1">{addFormErrors.price}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Stock <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    placeholder="50"
                    value={addFormData.stock}
                    onChange={(e) => setAddFormData((p) => ({ ...p, stock: e.target.value }))}
                    className={`w-full px-3.5 py-2.5 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                      addFormErrors.stock
                        ? "border-rose-300 focus:ring-rose-200"
                        : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                    }`}
                  />
                  {addFormErrors.stock && (
                    <p className="text-rose-600 text-xs mt-1">{addFormErrors.stock}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Unit</label>
                  <select
                    value={addFormData.unit}
                    onChange={(e) => setAddFormData((p) => ({ ...p, unit: e.target.value }))}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Image Input with Live Preview */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Image URL (Optional)
                </label>
                <input
                  type="url"
                  placeholder="https://... (leave empty for automatic produce matching)"
                  value={addFormData.image}
                  onChange={(e) => setAddFormData((p) => ({ ...p, image: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
                <div className="mt-2.5 p-3 bg-slate-50 rounded-2xl border border-slate-200 flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-200 shrink-0 border border-slate-300">
                    <img
                      src={
                        addFormData.image?.trim() ||
                        resolveProductImage({ name: addFormData.name, category: addFormData.category })
                      }
                      alt="Preview"
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.target.src = resolveProductImage({
                          name: addFormData.name,
                          category: addFormData.category,
                          images: [],
                        });
                      }}
                    />
                  </div>
                  <div className="text-xs text-slate-500 leading-tight">
                    <p className="font-bold text-slate-800">
                      {addFormData.image?.trim() ? "Custom Image Link" : "Automatic Identity Visual"}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {addFormData.name ? `Automatically resolves for "${addFormData.name}"` : "Matches crop name"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Description</label>
                <textarea
                  rows="2"
                  placeholder="Freshly harvested, naturally grown without synthetic chemicals..."
                  value={addFormData.description}
                  onChange={(e) => setAddFormData((p) => ({ ...p, description: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                ></textarea>
              </div>

              {/* Form Buttons */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-5 py-2.5 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAdd}
                  className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-6 py-2.5 rounded-xl text-sm shadow-md transition-all cursor-pointer flex items-center gap-2"
                >
                  {submittingAdd ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      Publishing...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      Publish Listing
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* EDIT PRODUCE MODAL                                                        */}
      {/* ========================================================================= */}
      {editingProduct && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-lg p-6 sm:p-8 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-6">
              <h2 className="text-xl font-black text-slate-900 flex items-center gap-2">
                <Edit3 className="w-5 h-5 text-emerald-600" />
                Edit Produce Listing
              </h2>
              <button
                onClick={() => setEditingProduct(null)}
                className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition"
                aria-label="Close edit modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editApiError && (
              <div className="mb-5 p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-xs flex items-center gap-2.5">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                <span>{editApiError}</span>
              </div>
            )}

            <form onSubmit={handleUpdateProduct} className="space-y-4">
              {/* Product Name */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Produce Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={editFormData.name}
                  onChange={(e) => setEditFormData((p) => ({ ...p, name: e.target.value }))}
                  className={`w-full px-4 py-2.5 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                    editFormErrors.name
                      ? "border-rose-300 focus:ring-rose-200 bg-rose-50/20"
                      : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                  }`}
                />
                {editFormErrors.name && (
                  <p className="text-rose-600 text-xs font-bold mt-1">{editFormErrors.name}</p>
                )}
              </div>

              {/* Category & Grade */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Category *</label>
                  <select
                    value={editFormData.category}
                    onChange={(e) => setEditFormData((p) => ({ ...p, category: e.target.value }))}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Quality Grade</label>
                  <select
                    value={editFormData.grade}
                    onChange={(e) => setEditFormData((p) => ({ ...p, grade: e.target.value }))}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {GRADES.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Price, Stock & Unit */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Price (₹) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={editFormData.price}
                    onChange={(e) => setEditFormData((p) => ({ ...p, price: e.target.value }))}
                    className={`w-full px-3.5 py-2.5 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                      editFormErrors.price
                        ? "border-rose-300 focus:ring-rose-200"
                        : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                    }`}
                  />
                  {editFormErrors.price && (
                    <p className="text-rose-600 text-xs mt-1">{editFormErrors.price}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Stock <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={editFormData.stock}
                    onChange={(e) => setEditFormData((p) => ({ ...p, stock: e.target.value }))}
                    className={`w-full px-3.5 py-2.5 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                      editFormErrors.stock
                        ? "border-rose-300 focus:ring-rose-200"
                        : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                    }`}
                  />
                  {editFormErrors.stock && (
                    <p className="text-rose-600 text-xs mt-1">{editFormErrors.stock}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Unit</label>
                  <select
                    value={editFormData.unit}
                    onChange={(e) => setEditFormData((p) => ({ ...p, unit: e.target.value }))}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Image Input with Live Preview */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Image URL
                </label>
                <input
                  type="url"
                  placeholder="https://..."
                  value={editFormData.image}
                  onChange={(e) => setEditFormData((p) => ({ ...p, image: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
                <div className="mt-2.5 p-3 bg-slate-50 rounded-2xl border border-slate-200 flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-200 shrink-0 border border-slate-300">
                    <img
                      src={
                        editFormData.image?.trim() ||
                        resolveProductImage({ name: editFormData.name, category: editFormData.category })
                      }
                      alt="Preview"
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.target.src = resolveProductImage({
                          name: editFormData.name,
                          category: editFormData.category,
                          images: [],
                        });
                      }}
                    />
                  </div>
                  <div className="text-xs text-slate-500 leading-tight">
                    <p className="font-bold text-slate-800">Image Preview</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Changing this updates the visual across the catalog
                    </p>
                  </div>
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Description</label>
                <textarea
                  rows="2"
                  value={editFormData.description}
                  onChange={(e) => setEditFormData((p) => ({ ...p, description: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                ></textarea>
              </div>

              {/* Form Buttons */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="px-5 py-2.5 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingEdit}
                  className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-6 py-2.5 rounded-xl text-sm shadow-md transition-all cursor-pointer flex items-center gap-2"
                >
                  {submittingEdit ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      Saving...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      Save Changes
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* DELETE CONFIRMATION MODAL (Accessible Dialog — NO window.confirm)          */}
      {/* ========================================================================= */}
      {deletingProduct && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-md p-6 sm:p-8 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center gap-3.5 mb-4 text-rose-600">
              <div className="p-3 bg-rose-50 rounded-2xl border border-rose-100">
                <AlertTriangle className="w-6 h-6 text-rose-600" />
              </div>
              <div>
                <h3 className="text-lg font-black text-slate-900">Remove Produce Listing</h3>
                <p className="text-xs text-slate-400">Confirmation required</p>
              </div>
            </div>

            <p className="text-sm text-slate-600 leading-relaxed mb-4">
              Are you sure you want to remove{" "}
              <strong className="text-slate-900 font-black">"{deletingProduct.name}"</strong> from your
              inventory?
            </p>

            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-xs text-slate-500 space-y-1.5 mb-5">
              <p className="font-bold text-slate-700">Integrity & Safety Rules:</p>
              <ul className="list-disc list-inside space-y-1 text-slate-600">
                <li>Historical order records are preserved automatically.</li>
                <li>Products with active auctions or fulfillment orders cannot be deleted.</li>
              </ul>
            </div>

            {deleteApiError && (
              <div className="mb-5 p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{deleteApiError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeletingProduct(null)}
                className="px-5 py-2.5 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={submittingDelete}
                className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold px-5 py-2.5 rounded-xl text-sm shadow-md transition-all cursor-pointer flex items-center gap-2"
              >
                {submittingDelete ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    Yes, Remove Listing
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
