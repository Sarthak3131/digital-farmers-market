import React, { useState, useEffect, useMemo } from "react";
import { useAuth } from "../../context/AuthContext";
import orderService from "../../services/orderService";
import productService from "../../services/productService";
import { resolveProductImage } from "../../utils/productImageResolver";
import {
  computeFarmerMetrics,
  getFarmerOrderItems,
  getFarmerOrderRevenue,
  getFarmerFulfillmentStatus,
} from "../../utils/farmerAnalytics";
import {
  Package,
  Truck,
  CheckCircle2,
  Clock,
  AlertCircle,
  Phone,
  MapPin,
  Search,
  RefreshCw,
  CreditCard,
  Banknote,
  Eye,
  X,
  ShoppingBag,
  Layers,
  Ban,
} from "lucide-react";
import io from "socket.io-client";

const STATUS_TABS = [
  { id: "all", label: "All Orders" },
  { id: "pending", label: "Pending" },
  { id: "processing", label: "Processing" },
  { id: "shipped", label: "Shipped" },
  { id: "delivered", label: "Delivered" },
  { id: "cancelled", label: "Cancelled" },
];

const NEXT_ACTION_BY_STATUS = {
  pending: {
    nextStatus: "processing",
    label: "Accept & Prepare Harvest",
    btnClass: "bg-purple-600 hover:bg-purple-700 text-white",
    icon: Clock,
  },
  processing: {
    nextStatus: "shipped",
    label: "Mark Dispatched",
    btnClass: "bg-blue-600 hover:bg-blue-700 text-white",
    icon: Truck,
  },
  shipped: {
    nextStatus: "delivered",
    label: "Mark Delivered",
    btnClass: "bg-emerald-600 hover:bg-emerald-700 text-white",
    icon: CheckCircle2,
  },
};

export default function FarmerOrders() {
  const { user } = useAuth();
  const farmerId = user?._id || user?.id;

  const [orders, setOrders] = useState([]);
  const [productIds, setProductIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [successToast, setSuccessToast] = useState(null);

  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [updatingId, setUpdatingId] = useState(null);
  const [selectedOrder, setSelectedOrder] = useState(null);

  const showToast = (msg) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 3500);
  };

  const fetchFarmerOrders = async () => {
    try {
      setLoading(true);
      setError(null);
      const token = localStorage.getItem("token");
      if (!token) {
        setError("Please sign in as a farmer to view your orders.");
        setLoading(false);
        return;
      }

      const [ordsRes, prodsRes] = await Promise.allSettled([
        orderService.getFarmerOrders(token),
        productService.getMyProducts(token),
      ]);

      if (ordsRes.status === "fulfilled") {
        setOrders(Array.isArray(ordsRes.value) ? ordsRes.value : []);
      } else {
        throw ordsRes.reason;
      }

      if (prodsRes.status === "fulfilled" && Array.isArray(prodsRes.value)) {
        setProductIds(prodsRes.value.map((p) => p._id));
      }
    } catch (err) {
      console.error("Failed to load farmer orders:", err);
      setError(
        err.response?.data?.message || err.message || "Unable to load harvest orders. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchFarmerOrders();

    const socketUrl = import.meta.env.VITE_SOCKET_URL || "http://localhost:5000";
    const token = localStorage.getItem("token");
    if (!token) return;

    const socket = io(socketUrl, {
      auth: { token },
      transports: ["websocket", "polling"],
    });

    socket.on("new_order", () => {
      fetchFarmerOrders();
    });

    socket.on("order_status_updated", () => {
      fetchFarmerOrders();
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  // Normalize orders to guarantee only farmer-owned items & farmer-isolated subtotals
  const isolatedOrders = useMemo(() => {
    return orders
      .map((order) => {
        const ownedItems = farmerId
          ? getFarmerOrderItems(order, farmerId, productIds)
          : Array.isArray(order.items)
          ? order.items
          : [];
        const farmerStatus = farmerId
          ? getFarmerFulfillmentStatus(order, farmerId, productIds)
          : order.farmerStatus || order.status;
        const farmerSubtotal =
          typeof order.farmerSubtotal === "number"
            ? order.farmerSubtotal
            : farmerId
            ? getFarmerOrderRevenue(order, farmerId, productIds)
            : 0;

        return {
          ...order,
          farmerItems: ownedItems,
          farmerStatus,
          farmerSubtotal,
        };
      })
      .filter((ord) => ord.farmerItems.length > 0);
  }, [orders, farmerId, productIds]);

  const metrics = useMemo(() => {
    return computeFarmerMetrics(orders, farmerId, productIds);
  }, [orders, farmerId, productIds]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return isolatedOrders.filter((order) => {
      const matchesStatus = statusFilter === "all" || order.farmerStatus === statusFilter;
      const matchesSearch =
        !q ||
        order.trackingId?.toLowerCase().includes(q) ||
        order._id?.toLowerCase().includes(q) ||
        order.buyer?.name?.toLowerCase().includes(q) ||
        order.shippingAddress?.name?.toLowerCase().includes(q) ||
        order.shippingAddress?.city?.toLowerCase().includes(q) ||
        order.shippingAddress?.address?.toLowerCase().includes(q) ||
        order.farmerItems.some((item) => item.name?.toLowerCase().includes(q));
      return matchesStatus && matchesSearch;
    });
  }, [isolatedOrders, statusFilter, searchQuery]);

  const handleFulfillStatus = async (orderId, nextStatus, itemId = null) => {
    try {
      setUpdatingId(itemId ? `${orderId}:${itemId}` : orderId);
      setActionError(null);
      const token = localStorage.getItem("token");
      const updatedProjection = await orderService.updateFarmerFulfillment(
        orderId,
        nextStatus,
        token,
        itemId
      );

      setOrders((prev) =>
        prev.map((o) => (o._id === orderId ? updatedProjection : o))
      );

      if (selectedOrder && selectedOrder._id === orderId) {
        const ownedItems = farmerId
          ? getFarmerOrderItems(updatedProjection, farmerId, productIds)
          : updatedProjection.items || [];
        setSelectedOrder({
          ...updatedProjection,
          farmerItems: ownedItems,
          farmerStatus: updatedProjection.farmerStatus || nextStatus,
          farmerSubtotal:
            typeof updatedProjection.farmerSubtotal === "number"
              ? updatedProjection.farmerSubtotal
              : getFarmerOrderRevenue(updatedProjection, farmerId, productIds),
        });
      }

      showToast(
        itemId
          ? `Item fulfillment updated to "${nextStatus}".`
          : `Your items updated to "${nextStatus}".`
      );
    } catch (err) {
      console.error("Fulfillment update error:", err);
      setActionError(
        err.response?.data?.message || err.message || "Failed to update fulfillment status."
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case "delivered":
      case "completed":
        return (
          <span className="px-2.5 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-[11px] font-black uppercase tracking-wider inline-flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Delivered
          </span>
        );
      case "shipped":
        return (
          <span className="px-2.5 py-1 bg-blue-50 text-blue-700 border border-blue-200 rounded-full text-[11px] font-black uppercase tracking-wider inline-flex items-center gap-1">
            <Truck className="w-3.5 h-3.5" /> Shipped
          </span>
        );
      case "processing":
        return (
          <span className="px-2.5 py-1 bg-purple-50 text-purple-700 border border-purple-200 rounded-full text-[11px] font-black uppercase tracking-wider inline-flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" /> Processing
          </span>
        );
      case "pending":
        return (
          <span className="px-2.5 py-1 bg-amber-50 text-amber-700 border border-amber-200 rounded-full text-[11px] font-black uppercase tracking-wider inline-flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5" /> Pending
          </span>
        );
      case "cancelled":
        return (
          <span className="px-2.5 py-1 bg-rose-50 text-rose-700 border border-rose-200 rounded-full text-[11px] font-black uppercase tracking-wider inline-flex items-center gap-1">
            <Ban className="w-3.5 h-3.5" /> Cancelled
          </span>
        );
      default:
        return (
          <span className="px-2.5 py-1 bg-slate-100 text-slate-700 rounded-full text-[11px] font-black uppercase">
            {status}
          </span>
        );
    }
  };

  const getPaymentBadge = (order) => {
    const method = (order.paymentMethod || "COD").toUpperCase();
    const isCOD = method === "COD";
    const payStatus = order.paymentStatus || "pending";

    if (payStatus === "failed" || payStatus === "refunded") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
          <CreditCard className="w-3 h-3" />
          {method} • {payStatus === "refunded" ? "Refunded" : "Payment Failed"}
        </span>
      );
    }

    if (payStatus === "completed") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
          {isCOD ? <Banknote className="w-3 h-3" /> : <CreditCard className="w-3 h-3" />}
          {method} • Paid
        </span>
      );
    }

    if (isCOD) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
          <Banknote className="w-3 h-3" />
          COD • Collect on Delivery
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
        <CreditCard className="w-3 h-3" />
        {method} • Awaiting Payment
      </span>
    );
  };

  const isFulfillmentBlockedByPayment = (order) => {
    const method = (order.paymentMethod || "COD").toUpperCase();
    const payStatus = order.paymentStatus || "pending";
    if (payStatus === "failed" || payStatus === "refunded") {
      return `Payment is ${payStatus}`;
    }
    if (method !== "COD" && payStatus !== "completed") {
      return "Awaiting buyer payment confirmation";
    }
    return null;
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 font-sans text-slate-800 max-w-7xl mx-auto space-y-6">
      {/* Success Toast */}
      {successToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-900 text-white px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border border-emerald-700 animate-in fade-in slide-in-from-bottom-4 duration-300">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-sm font-semibold">{successToast}</span>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-gradient-to-r from-emerald-800 to-teal-900 rounded-3xl p-6 sm:p-8 text-white shadow-sm relative overflow-hidden">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <span className="text-emerald-300 font-bold text-xs uppercase tracking-wider bg-emerald-700/50 px-3 py-1 rounded-full border border-emerald-600/40 inline-block mb-3">
              Independent Farm Fulfillment
            </span>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-3">
              <Package className="w-8 h-8 text-emerald-400 shrink-0" />
              Produce Orders & Fulfillment
            </h1>
            <p className="text-emerald-100/80 text-sm mt-1 max-w-2xl">
              Manage incoming orders containing your farm produce, advance shipment steps independently, and verify line-item earnings.
            </p>
          </div>
          <button
            onClick={fetchFarmerOrders}
            disabled={loading}
            className="self-start md:self-auto px-4 py-2.5 bg-white/10 hover:bg-white/20 text-white border border-white/20 font-bold rounded-xl text-sm transition flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            Refresh Orders
          </button>
        </div>
        <div className="absolute right-0 bottom-0 opacity-10 transform translate-x-12 translate-y-12 pointer-events-none">
          <ShoppingBag className="w-64 h-64 text-white" />
        </div>
      </div>

      {/* Fetch Error Banner */}
      {error && (
        <div className="p-4 bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl flex items-center justify-between gap-4 text-sm">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={fetchFarmerOrders}
            className="px-3.5 py-1.5 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-xl font-bold text-xs transition flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* Action Error Banner */}
      {actionError && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl flex items-center justify-between gap-4 text-sm">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            onClick={() => setActionError(null)}
            className="p-1 text-rose-500 hover:text-rose-700 rounded-lg cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Stats Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Farmer Orders</p>
          <h3 className="text-3xl font-black text-slate-900 mt-1">{isolatedOrders.length}</h3>
          <p className="text-xs text-slate-400 mt-1">Containing your produce</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-amber-200 shadow-xs">
          <p className="text-xs font-bold text-amber-700 uppercase tracking-wider">Active Shipments</p>
          <h3 className="text-3xl font-black text-amber-700 mt-1">{metrics.activeFulfillmentCount}</h3>
          <p className="text-xs text-amber-600/80 mt-1">Pending harvest or dispatch</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-emerald-200 shadow-xs">
          <p className="text-xs font-bold text-emerald-700 uppercase tracking-wider">Delivered & Paid</p>
          <h3 className="text-3xl font-black text-emerald-700 mt-1">{metrics.deliveredOrdersCount}</h3>
          <p className="text-xs text-emerald-600/80 mt-1">Delivered &amp; Marked Paid Orders</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <p className="text-xs font-bold text-blue-700 uppercase tracking-wider">Gross Produce Sales</p>
          <h3 className="text-3xl font-black text-slate-900 mt-1">
            ₹{metrics.grossRevenue.toLocaleString("en-IN")}
          </h3>
          <p className="text-xs text-slate-400 mt-1">Isolated line-item revenue</p>
        </div>
      </div>

      {/* Search & Status Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col lg:flex-row gap-4 justify-between items-stretch lg:items-center">
        <div className="relative w-full lg:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search order ID, buyer, city, item..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-8 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1 lg:pb-0">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition cursor-pointer ${
                statusFilter === tab.id
                  ? "bg-emerald-700 text-white shadow-xs"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Orders List / Loading / Empty State */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4 animate-pulse"
            >
              <div className="flex justify-between items-center">
                <div className="h-6 bg-slate-200 rounded w-48"></div>
                <div className="h-9 bg-slate-100 rounded-xl w-36"></div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="h-24 bg-slate-100 rounded-2xl"></div>
                <div className="md:col-span-2 h-24 bg-slate-100 rounded-2xl"></div>
              </div>
            </div>
          ))}
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="bg-white rounded-3xl border border-dashed border-slate-300 p-12 text-center space-y-3">
          <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center mx-auto text-slate-400">
            <Package className="w-8 h-8" />
          </div>
          <h3 className="text-lg font-black text-slate-900">
            {isolatedOrders.length === 0 ? "No Customer Orders Yet" : "No Orders Match Filters"}
          </h3>
          <p className="text-slate-500 text-sm max-w-md mx-auto">
            {isolatedOrders.length === 0
              ? "When customers purchase produce from your farm, their isolated line items will appear here for fulfillment."
              : "Try clearing your search term or selecting a different status filter."}
          </p>
          {isolatedOrders.length > 0 && (
            <button
              onClick={() => {
                setStatusFilter("all");
                setSearchQuery("");
              }}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {filteredOrders.map((order) => {
            const activeOwnedStates = [
              ...new Set(
                order.farmerItems
                  .map((it) => it.fulfillmentStatus || order.farmerStatus)
                  .filter((st) => st !== "cancelled")
              ),
            ];
            const hasMixedOwnedStates = activeOwnedStates.length > 1;
            const nextAction = !hasMixedOwnedStates
              ? NEXT_ACTION_BY_STATUS[order.farmerStatus]
              : null;
            const paymentBlockReason = isFulfillmentBlockedByPayment(order);
            const isUpdatingOrder = updatingId === order._id;

            return (
              <div
                key={order._id}
                className="bg-white rounded-3xl border border-slate-200 shadow-xs hover:border-emerald-300 transition-all overflow-hidden"
              >
                {/* Order Card Header */}
                <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono font-black text-base text-slate-900">
                        {order.trackingId || order._id}
                      </span>
                      {getStatusBadge(order.farmerStatus)}
                      {order.isMultiSeller && (
                        <span className="px-2.5 py-1 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-full text-[11px] font-bold inline-flex items-center gap-1">
                          <Layers className="w-3 h-3" />
                          Multi-Seller Cart
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-500">
                      <span>
                        Placed {new Date(order.createdAt).toLocaleDateString()} at{" "}
                        {new Date(order.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                      {getPaymentBadge(order)}
                    </div>
                  </div>

                  {/* Fulfillment & Detail Actions */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      onClick={() => setSelectedOrder(order)}
                      className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Order Details
                    </button>

                    {nextAction && order.status !== "cancelled" && (
                      paymentBlockReason ? (
                        <span
                          className="px-3.5 py-2 bg-slate-100 text-slate-500 border border-slate-200 font-bold rounded-xl text-xs inline-flex items-center gap-1.5"
                          title={paymentBlockReason}
                        >
                          <Clock className="w-3.5 h-3.5" />
                          {paymentBlockReason}
                        </span>
                      ) : (
                        <button
                          disabled={isUpdatingOrder}
                          onClick={() => handleFulfillStatus(order._id, nextAction.nextStatus)}
                          className={`px-4 py-2 font-bold rounded-xl text-xs transition-all shadow-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${nextAction.btnClass}`}
                        >
                          <nextAction.icon className="w-3.5 h-3.5" />
                          {isUpdatingOrder ? "Updating..." : nextAction.label}
                        </button>
                      )
                    )}
                    {hasMixedOwnedStates && order.status !== "cancelled" && (
                      <span className="px-3 py-1.5 bg-slate-100 text-slate-600 border border-slate-200 rounded-xl text-[11px] font-bold">
                        Update items individually below
                      </span>
                    )}
                  </div>
                </div>

                {/* Order Body: Customer & Farmer-Only Items */}
                <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-3 gap-6">
                  {/* Customer & Delivery Info */}
                  <div className="space-y-2 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                    <h4 className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      Customer & Delivery
                    </h4>
                    <p className="text-sm font-bold text-slate-900">
                      {order.buyer?.name || order.shippingAddress?.name || "Customer"}
                    </p>
                    <p className="text-xs text-slate-600 flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>
                        {order.buyer?.phone || order.shippingAddress?.phone || "No phone provided"}
                      </span>
                    </p>
                    <p className="text-xs text-slate-600 flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                      <span>
                        {order.shippingAddress?.address || "Address unavailable"}
                        {order.shippingAddress?.city ? `, ${order.shippingAddress.city}` : ""}
                        {order.shippingAddress?.pincode ? ` - ${order.shippingAddress.pincode}` : ""}
                      </span>
                    </p>
                  </div>

                  {/* Farmer-Only Produce Line Items */}
                  <div className="lg:col-span-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                        Your Produce Items ({order.farmerItems.length})
                      </h4>
                      {order.isMultiSeller && (
                        <span className="text-[11px] text-slate-400">
                          Showing only items sold by your farm
                        </span>
                      )}
                    </div>

                    <div className="bg-slate-50 rounded-2xl border border-slate-100 divide-y divide-slate-200/70">
                      {order.farmerItems.map((item, idx) => {
                        const qty = Number(item.quantity) || 0;
                        const price = Number(item.price) || 0;
                        const lineTotal = item.lineTotal ?? price * qty;
                        const itemImg = resolveProductImage({
                          name: item.name,
                          category: item.product?.category,
                          images: item.image ? [item.image] : item.product?.images || [],
                        });

                        return (
                          <div
                            key={item._id || idx}
                            className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <img
                                src={itemImg}
                                alt={item.name}
                                className="w-12 h-12 rounded-xl object-cover bg-slate-200 shrink-0 border border-slate-200"
                                onError={(e) => {
                                  e.target.src = resolveProductImage({
                                    name: item.name,
                                    category: item.product?.category,
                                    images: [],
                                  });
                                }}
                              />
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-900 truncate">
                                  {item.name}
                                </p>
                                <p className="text-xs text-slate-500">
                                  {qty} {item.unit || "kg"} × ₹{price.toLocaleString("en-IN")}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 shrink-0">
                              {getStatusBadge(item.fulfillmentStatus || order.farmerStatus)}
                              {(() => {
                                const itemSt = item.fulfillmentStatus || order.farmerStatus;
                                const itemNext = NEXT_ACTION_BY_STATUS[itemSt];
                                const isUpdatingItem = updatingId === `${order._id}:${item._id}`;
                                if (
                                  order.farmerItems.length > 1 &&
                                  item._id &&
                                  itemNext &&
                                  order.status !== "cancelled" &&
                                  !paymentBlockReason
                                ) {
                                  return (
                                    <button
                                      disabled={isUpdatingItem || isUpdatingOrder}
                                      onClick={() =>
                                        handleFulfillStatus(order._id, itemNext.nextStatus, item._id)
                                      }
                                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 ${itemNext.btnClass}`}
                                    >
                                      {isUpdatingItem ? "..." : itemNext.label}
                                    </button>
                                  );
                                }
                                return null;
                              })()}
                              <span className="font-black text-slate-900 text-sm">
                                ₹{lineTotal.toLocaleString("en-IN")}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between pt-1 px-1">
                      <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                        Your Produce Subtotal
                      </span>
                      <span className="text-lg font-black text-emerald-700">
                        ₹{order.farmerSubtotal.toLocaleString("en-IN")}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Order Detail Modal (Farmer-Isolated View Only) */}
      {selectedOrder && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-xl p-6 sm:p-8 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-5">
              <div>
                <h2 className="text-xl font-black text-slate-900">Order Fulfillment Details</h2>
                <p className="text-xs font-mono text-slate-500 mt-0.5">
                  {selectedOrder.trackingId || selectedOrder._id}
                </p>
              </div>
              <button
                onClick={() => setSelectedOrder(null)}
                className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                aria-label="Close order details"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                <div>
                  <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                    Your Fulfillment Status
                  </p>
                  <div className="mt-1">{getStatusBadge(selectedOrder.farmerStatus)}</div>
                </div>
                <div className="text-left sm:text-right">
                  <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                    Payment Status
                  </p>
                  <div className="mt-1">{getPaymentBadge(selectedOrder)}</div>
                </div>
              </div>

              {selectedOrder.isMultiSeller && (
                <div className="p-3.5 bg-indigo-50 border border-indigo-200 rounded-2xl text-xs text-indigo-800 flex items-start gap-2.5">
                  <Layers className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                  <span>
                    This customer order contains items from multiple farms. Only your farm&apos;s line items and independent fulfillment status are shown here.
                  </span>
                </div>
              )}

              <div>
                <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                  Delivery Destination
                </h3>
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 space-y-1.5 text-xs text-slate-600">
                  <p className="text-sm font-bold text-slate-900">
                    {selectedOrder.buyer?.name || selectedOrder.shippingAddress?.name || "Customer"}
                  </p>
                  <p className="flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    {selectedOrder.buyer?.phone || selectedOrder.shippingAddress?.phone || "No phone provided"}
                  </p>
                  <p className="flex items-start gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                    <span>
                      {selectedOrder.shippingAddress?.address || "Address unavailable"}
                      {selectedOrder.shippingAddress?.city ? `, ${selectedOrder.shippingAddress.city}` : ""}
                      {selectedOrder.shippingAddress?.state ? `, ${selectedOrder.shippingAddress.state}` : ""}
                      {selectedOrder.shippingAddress?.pincode ? ` - ${selectedOrder.shippingAddress.pincode}` : ""}
                    </span>
                  </p>
                  {selectedOrder.shippingAddress?.instructions && (
                    <p className="text-slate-500 pt-1">
                      Note: {selectedOrder.shippingAddress.instructions}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                  Your Owned Produce Items
                </h3>
                <div className="bg-slate-50 rounded-2xl border border-slate-100 divide-y divide-slate-200/70">
                  {selectedOrder.farmerItems.map((item, idx) => {
                    const qty = Number(item.quantity) || 0;
                    const price = Number(item.price) || 0;
                    const lineTotal = item.lineTotal ?? price * qty;
                    const itemImg = resolveProductImage({
                      name: item.name,
                      category: item.product?.category,
                      images: item.image ? [item.image] : item.product?.images || [],
                    });

                    return (
                      <div key={item._id || idx} className="p-3.5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={itemImg}
                            alt={item.name}
                            className="w-11 h-11 rounded-xl object-cover bg-slate-200 shrink-0"
                            onError={(e) => {
                              e.target.src = resolveProductImage({
                                name: item.name,
                                category: item.product?.category,
                                images: [],
                              });
                            }}
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900 truncate">{item.name}</p>
                            <p className="text-xs text-slate-500">
                              {qty} {item.unit || "kg"} × ₹{price.toLocaleString("en-IN")}
                            </p>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-sm font-black text-slate-900">
                            ₹{lineTotal.toLocaleString("en-IN")}
                          </p>
                          <span className="text-[10px] uppercase font-bold text-slate-500">
                            {item.fulfillmentStatus || selectedOrder.farmerStatus}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                  Your Farm Produce Subtotal
                </span>
                <span className="text-2xl font-black text-emerald-700">
                  ₹{selectedOrder.farmerSubtotal.toLocaleString("en-IN")}
                </span>
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-slate-100 flex justify-end gap-3">
              <button
                onClick={() => setSelectedOrder(null)}
                className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition cursor-pointer"
              >
                Close
              </button>
              {(() => {
                const modalActiveStates = [
                  ...new Set(
                    selectedOrder.farmerItems
                      .map((it) => it.fulfillmentStatus || selectedOrder.farmerStatus)
                      .filter((st) => st !== "cancelled")
                  ),
                ];
                const modalNext =
                  modalActiveStates.length === 1
                    ? NEXT_ACTION_BY_STATUS[selectedOrder.farmerStatus]
                    : null;
                if (
                  modalNext &&
                  selectedOrder.status !== "cancelled" &&
                  !isFulfillmentBlockedByPayment(selectedOrder)
                ) {
                  return (
                    <button
                      disabled={updatingId === selectedOrder._id}
                      onClick={() => handleFulfillStatus(selectedOrder._id, modalNext.nextStatus)}
                      className={`px-5 py-2.5 rounded-xl font-bold text-xs transition cursor-pointer disabled:opacity-50 ${modalNext.btnClass}`}
                    >
                      {updatingId === selectedOrder._id ? "Updating..." : modalNext.label}
                    </button>
                  );
                }
                return null;
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
