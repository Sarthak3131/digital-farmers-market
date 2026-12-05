import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import productService from "../../services/productService";
import { resolveProductImage, getDefaultProduceWebUrl } from "../../utils/productImageResolver";
import {
  Package,
  Plus,
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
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

export default function AddProduct() {
  const navigate = useNavigate();

  const [formData, setFormData] = useState({
    name: "",
    category: "Vegetables",
    price: "",
    stock: "50",
    unit: "kg",
    grade: "A",
    description: "",
    image: "",
  });

  const [formErrors, setFormErrors] = useState({});
  const [apiError, setApiError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const validateForm = () => {
    const errors = {};
    if (!formData.name || !formData.name.trim()) {
      errors.name = "Produce name is required";
    }
    const numPrice = Number(formData.price);
    if (!formData.price || isNaN(numPrice) || numPrice <= 0) {
      errors.price = "Enter a valid positive price greater than 0";
    }
    const numStock = Number(formData.stock);
    if (formData.stock === "" || isNaN(numStock) || numStock < 0) {
      errors.stock = "Enter valid stock of 0 or greater";
    }
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateForm()) return;

    setSubmitting(true);
    setApiError("");

    try {
      const token = localStorage.getItem("token");
      const chosenImage = formData.image?.trim()
        ? formData.image.trim()
        : getDefaultProduceWebUrl({ name: formData.name, category: formData.category });

      const payload = {
        name: formData.name.trim(),
        category: formData.category,
        price: Number(formData.price),
        stock: Number(formData.stock),
        unit: formData.unit,
        grade: formData.grade,
        description: formData.description.trim(),
        images: [chosenImage],
      };

      await productService.createProduct(payload, token);
      navigate("/farmer/products");
    } catch (err) {
      console.error("Create product failed:", err);
      setApiError(
        err.response?.data?.message || err.message || "Failed to create produce listing."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 font-sans text-slate-800 max-w-3xl mx-auto space-y-6">
      {/* Header with Back Button */}
      <div className="flex items-center gap-4">
        <button
          onClick={() => navigate("/farmer/products")}
          className="p-2.5 bg-white border border-slate-200 rounded-2xl hover:bg-slate-50 transition text-slate-600 cursor-pointer shadow-2xs"
          aria-label="Back to inventory"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <Plus className="w-6 h-6 text-emerald-600" />
            Add New Produce Listing
          </h1>
          <p className="text-slate-500 text-xs mt-0.5">
            Publish freshly harvested goods to the marketplace catalog
          </p>
        </div>
      </div>

      {apiError && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-xs flex items-center gap-2.5">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span>{apiError}</span>
        </div>
      )}

      {/* Form Card */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-xs">
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Produce Name */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Produce Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              placeholder="e.g. Organic Alphonso Mangoes"
              value={formData.name}
              onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value }))}
              className={`w-full px-4 py-3 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                formErrors.name
                  ? "border-rose-300 focus:ring-rose-200 bg-rose-50/20"
                  : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
              }`}
            />
            {formErrors.name && (
              <p className="text-rose-600 text-xs font-bold mt-1">{formErrors.name}</p>
            )}
          </div>

          {/* Category & Grade */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Category *</label>
              <select
                value={formData.category}
                onChange={(e) => setFormData((p) => ({ ...p, category: e.target.value }))}
                className="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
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
                value={formData.grade}
                onChange={(e) => setFormData((p) => ({ ...p, grade: e.target.value }))}
                className="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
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
                value={formData.price}
                onChange={(e) => setFormData((p) => ({ ...p, price: e.target.value }))}
                className={`w-full px-3.5 py-3 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                  formErrors.price
                    ? "border-rose-300 focus:ring-rose-200"
                    : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                }`}
              />
              {formErrors.price && (
                <p className="text-rose-600 text-xs mt-1">{formErrors.price}</p>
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
                value={formData.stock}
                onChange={(e) => setFormData((p) => ({ ...p, stock: e.target.value }))}
                className={`w-full px-3.5 py-3 bg-slate-50 border rounded-xl text-sm focus:outline-none focus:ring-2 transition ${
                  formErrors.stock
                    ? "border-rose-300 focus:ring-rose-200"
                    : "border-slate-200 focus:ring-emerald-500/20 focus:border-emerald-500"
                }`}
              />
              {formErrors.stock && (
                <p className="text-rose-600 text-xs mt-1">{formErrors.stock}</p>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Unit</label>
              <select
                value={formData.unit}
                onChange={(e) => setFormData((p) => ({ ...p, unit: e.target.value }))}
                className="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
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
              value={formData.image}
              onChange={(e) => setFormData((p) => ({ ...p, image: e.target.value }))}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
            <div className="mt-3 p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-xl overflow-hidden bg-slate-200 shrink-0 border border-slate-300">
                <img
                  src={
                    formData.image?.trim() ||
                    resolveProductImage({ name: formData.name, category: formData.category })
                  }
                  alt="Preview"
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    e.target.src = resolveProductImage({
                      name: formData.name,
                      category: formData.category,
                      images: [],
                    });
                  }}
                />
              </div>
              <div className="text-xs text-slate-500 leading-tight">
                <p className="font-bold text-slate-800">
                  {formData.image?.trim() ? "Custom Image Link" : "Automatic Identity Visual"}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {formData.name ? `Automatically resolves for "${formData.name}"` : "Matches crop name"}
                </p>
              </div>
            </div>
          </div>

          {/* Description */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Description</label>
            <textarea
              rows="3"
              placeholder="Freshly harvested, naturally grown without synthetic chemicals..."
              value={formData.description}
              onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            ></textarea>
          </div>

          {/* Actions */}
          <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => navigate("/farmer/products")}
              className="px-5 py-2.5 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-100 transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-6 py-2.5 rounded-xl text-sm shadow-md transition-all cursor-pointer flex items-center gap-2"
            >
              {submitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  Publishing...
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  Publish Produce
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
