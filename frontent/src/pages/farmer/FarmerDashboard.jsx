import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Package, TrendingUp, DollarSign, ShoppingBag, ArrowRight, Clock, AlertCircle, RotateCcw } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import productService from '../../services/productService';
import orderService from '../../services/orderService';
import {
  computeFarmerMetrics,
  computeWeeklyRevenueTrend,
  fetchFarmerPortfolioSnapshot,
  getFarmerOrderRevenue,
  getFarmerOrderItems,
} from '../../utils/farmerAnalytics';

export default function FarmerDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [productCount, setProductCount] = useState(0);
  const [productIds, setProductIds] = useState([]);
  const [orders, setOrders] = useState([]);
  const [dataAvailability, setDataAvailability] = useState({
    productsOk: false,
    ordersOk: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const mountedRef = useRef(true);
  const fetchIdRef = useRef(0);

  const farmerId = user?._id || user?.id;

  const loadDashboardData = useCallback(async () => {
    const requestId = ++fetchIdRef.current;
    setLoading(true);
    setError(null);

    try {
      const token = localStorage.getItem('token');
      const snapshot = await fetchFarmerPortfolioSnapshot({
        token,
        fetchProducts: productService.getMyProducts,
        fetchOrders: orderService.getFarmerOrders,
        isStale: () => !mountedRef.current || fetchIdRef.current !== requestId,
      });

      if (snapshot.stale || !mountedRef.current || fetchIdRef.current !== requestId) {
        return;
      }

      if (snapshot.productsOk) {
        setProductCount(snapshot.products.length);
        setProductIds(snapshot.products.map((p) => p._id));
      } else {
        setProductCount(0);
        setProductIds([]);
      }

      if (snapshot.ordersOk) {
        setOrders(snapshot.orders);
      } else {
        setOrders([]);
      }

      setDataAvailability({
        productsOk: snapshot.productsOk,
        ordersOk: snapshot.ordersOk,
      });
      setError(snapshot.errorMessage || null);
    } catch (err) {
      if (!mountedRef.current || fetchIdRef.current !== requestId) {
        return;
      }
      console.error('Farmer dashboard fetch error:', err);
      setProductCount(0);
      setProductIds([]);
      setOrders([]);
      setDataAvailability({ productsOk: false, ordersOk: false });
      setError('Unable to synchronize live dashboard data. Please try again.');
    } finally {
      if (mountedRef.current && fetchIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadDashboardData();
    return () => {
      mountedRef.current = false;
    };
  }, [loadDashboardData]);

  // Compute authoritative farmer metrics from actual line items
  const metrics = useMemo(() => {
    return computeFarmerMetrics(orders, farmerId, productIds);
  }, [orders, farmerId, productIds]);

  // Compute authentic 7-day revenue trend
  const chartData = useMemo(() => {
    return computeWeeklyRevenueTrend(orders, farmerId, productIds);
  }, [orders, farmerId, productIds]);

  const hasAnyWeeklyRevenue = useMemo(() => {
    return chartData.some((d) => d.revenue > 0);
  }, [chartData]);

  const recentOrders = useMemo(() => {
    return (metrics.ordersWithFarmerItems || []).slice(0, 4);
  }, [metrics.ordersWithFarmerItems]);

  if (loading) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 font-sans max-w-7xl mx-auto space-y-6">
        <div className="h-44 bg-slate-200/60 rounded-3xl animate-pulse"></div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
          <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
          <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-80 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
          <div className="h-80 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 font-sans text-slate-800 max-w-7xl mx-auto space-y-8">
      {/* Welcome Banner */}
      <div className="bg-gradient-to-r from-emerald-800 via-emerald-700 to-emerald-900 rounded-3xl p-6 sm:p-8 text-white relative overflow-hidden shadow-sm">
        <div className="relative z-10 max-w-2xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-900/60 border border-emerald-500/30 text-emerald-300 text-xs font-bold mb-3">
            <span>Live Farm Management</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black mb-2 tracking-tight">
            Welcome back, {user?.name || 'Farmer'}! 🌾
          </h1>
          <p className="text-emerald-100/90 text-sm leading-relaxed">
            Your dashboard metrics reflect genuine item sales, pending fulfillment tasks, and authentic
            orders for your fresh produce.
          </p>
        </div>
        <div className="absolute right-0 bottom-0 opacity-10 transform translate-x-12 translate-y-12 pointer-events-none">
          <Package className="w-64 h-64 text-white" />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {!dataAvailability.productsOk && !dataAvailability.ordersOk
                  ? 'Unable to load dashboard metrics'
                  : 'Partial dashboard data loaded'}
              </p>
              <p className="text-amber-800">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadDashboardData()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-200 hover:bg-amber-300 text-amber-950 rounded-lg font-bold text-xs transition-colors shrink-0 self-start sm:self-auto cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {!dataAvailability.productsOk && !dataAvailability.ordersOk ? (
        <div className="bg-white rounded-3xl border border-rose-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Farm Data Unavailable</h2>
            <p className="text-sm text-slate-600 mt-1">
              {error || 'Live inventory and order metrics could not be retrieved from the server.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadDashboardData()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Retry Loading Dashboard
          </button>
        </div>
      ) : (
        <>
          {/* Stats Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {/* Card 1: Active Listings */}
            <div className="bg-white p-6 rounded-2xl shadow-xs border border-slate-200">
              <div className="flex justify-between items-start mb-4">
                <div className="p-3 bg-emerald-50 rounded-xl">
                  <Package className="w-6 h-6 text-emerald-600" />
                </div>
                <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-100">
                  Active Produce
                </span>
              </div>
              <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Inventory Items</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {dataAvailability.productsOk ? productCount : '—'}
              </h3>
              <p className="text-slate-400 text-xs mt-2">
                {dataAvailability.productsOk ? 'Listed on marketplace' : 'Inventory unavailable'}
              </p>
            </div>

            {/* Card 2: Orders Count */}
            <div className="bg-white p-6 rounded-2xl shadow-xs border border-slate-200">
              <div className="flex justify-between items-start mb-4">
                <div className="p-3 bg-amber-50 rounded-xl">
                  <ShoppingBag className="w-6 h-6 text-amber-600" />
                </div>
                <span className="text-[11px] font-bold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-full border border-amber-100">
                  Direct Orders
                </span>
              </div>
              <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Total Customer Orders</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {dataAvailability.ordersOk ? metrics.totalFarmerOrders : '—'}
              </h3>
              <p className="text-slate-400 text-xs mt-2">
                {dataAvailability.ordersOk ? 'Orders with your goods' : 'Orders unavailable'}
              </p>
            </div>

            {/* Card 3: Action Required */}
            <div className="bg-white p-6 rounded-2xl shadow-xs border border-slate-200">
              <div className="flex justify-between items-start mb-4">
                <div className="p-3 bg-purple-50 rounded-xl">
                  <Clock className="w-6 h-6 text-purple-600" />
                </div>
                <span className="text-[11px] font-bold text-purple-700 bg-purple-50 px-2.5 py-1 rounded-full border border-purple-100">
                  Fulfillment
                </span>
              </div>
              <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Active Shipments</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {dataAvailability.ordersOk ? metrics.activeFulfillmentCount : '—'}
              </h3>
              <p className="text-slate-400 text-xs mt-2">
                {dataAvailability.ordersOk ? 'Pending harvest / dispatch' : 'Orders unavailable'}
              </p>
            </div>

            {/* Card 4: Gross Farm Revenue */}
            <div className="bg-white p-6 rounded-2xl shadow-xs border border-slate-200">
              <div className="flex justify-between items-start mb-4">
                <div className="p-3 bg-blue-50 rounded-xl">
                  <DollarSign className="w-6 h-6 text-blue-600" />
                </div>
                <span className="text-[11px] font-bold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-full border border-blue-100">
                  Produce Sales
                </span>
              </div>
              <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Total Farm Sales</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {dataAvailability.ordersOk
                  ? `₹${metrics.grossRevenue.toLocaleString('en-IN')}`
                  : '—'}
              </h3>
              <p className="text-slate-400 text-xs mt-2">
                {dataAvailability.ordersOk ? 'Settled + pending harvest' : 'Revenue unavailable'}
              </p>
            </div>
          </div>

          {/* Middle Section: Authentic Weekly Graph & Activity Feed */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Authentic Weekly Revenue Trend */}
            <div className="bg-white p-6 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    <TrendingUp className="w-5 h-5 text-emerald-600" />
                    7-Day Revenue Trajectory
                  </h2>
                  <span className="text-xs font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-lg">
                    Trailing 7 Days
                  </span>
                </div>
                <p className="text-xs text-slate-500 mb-6">
                  Daily revenue aggregated strictly from your fulfilled and in-progress produce orders.
                </p>

                {dataAvailability.ordersOk ? (
                  <div className="h-[280px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                        <defs>
                          <linearGradient id="dashboardRevenueGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: '#64748b', fontSize: 12, fontWeight: 600 }}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: '#64748b', fontSize: 11 }}
                          tickFormatter={(val) => `₹${val}`}
                        />
                        <Tooltip
                          contentStyle={{
                            borderRadius: '12px',
                            border: '1px solid #e2e8f0',
                            boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.05)',
                          }}
                          formatter={(val) => [`₹${Number(val).toLocaleString('en-IN')}`, 'Produce Sales']}
                          labelFormatter={(label, payload) => {
                            if (payload && payload.length > 0 && payload[0].payload) {
                              return `${label} (${payload[0].payload.dateLabel})`;
                            }
                            return label;
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="revenue"
                          stroke="#10b981"
                          strokeWidth={2.5}
                          fillOpacity={1}
                          fill="url(#dashboardRevenueGrad)"
                          dot={{ r: 4, fill: '#10b981', strokeWidth: 2, stroke: '#ffffff' }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="h-[280px] rounded-2xl border border-dashed border-amber-200 bg-amber-50/40 flex flex-col items-center justify-center p-6 text-center gap-3">
                    <AlertCircle className="w-7 h-7 text-amber-600" />
                    <p className="text-sm font-semibold text-slate-800">
                      Revenue trajectory unavailable because orders failed to load.
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadDashboardData()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-200 hover:bg-amber-300 text-amber-950 text-xs font-bold cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Retry
                    </button>
                  </div>
                )}
              </div>

              {dataAvailability.ordersOk && !hasAnyWeeklyRevenue && (
                <p className="text-xs text-slate-400 text-center py-2 bg-slate-50 rounded-xl mt-3">
                  No sales recorded over the last 7 calendar days. Incoming orders will reflect here live.
                </p>
              )}
            </div>

            {/* Activity Feed */}
            <div className="bg-white p-6 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="flex justify-between items-center mb-4">
                  <h2 className="text-lg font-bold text-slate-900">Recent Customer Orders</h2>
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                    Active Listings
                  </span>
                </div>
                <p className="text-xs text-slate-500 mb-4">
                  Showing recent harvest orders containing produce from your farm.
                </p>

                {!dataAvailability.ordersOk ? (
                  <div className="text-center py-10 bg-amber-50/40 rounded-xl border border-dashed border-amber-200 space-y-2 px-4">
                    <AlertCircle className="w-8 h-8 text-amber-600 mx-auto" />
                    <p className="text-slate-800 font-bold text-sm">Recent orders unavailable</p>
                    <p className="text-slate-500 text-xs">
                      Retry loading dashboard data to view recent customer orders.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {recentOrders.map((order) => {
                      const farmerRev = getFarmerOrderRevenue(order, farmerId, productIds);
                      const farmerItems = getFarmerOrderItems(order, farmerId, productIds);

                      return (
                        <div
                          key={order._id}
                          className="flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100/80 rounded-xl transition-colors border border-slate-100"
                        >
                          <div className="min-w-0 pr-3">
                            <p className="text-sm font-bold text-slate-900 truncate">
                              {order.buyer?.name || order.shippingAddress?.name || 'Customer'}
                            </p>
                            <p className="text-xs text-slate-500 font-mono mt-0.5">
                              {order.trackingId || order._id.slice(-8)} • {farmerItems.length} item
                              {farmerItems.length === 1 ? '' : 's'}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-sm font-black text-emerald-700">
                              ₹{farmerRev.toLocaleString('en-IN')}
                            </p>
                            <span className="text-[10px] uppercase font-bold text-slate-600 bg-slate-200 px-2 py-0.5 rounded-full inline-block mt-1">
                              {order.farmerStatus || order.status}
                            </span>
                          </div>
                        </div>
                      );
                    })}

                    {recentOrders.length === 0 && (
                      <div className="text-center py-10 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                        <ShoppingBag className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                        <p className="text-slate-600 font-bold text-sm">No customer orders yet</p>
                        <p className="text-slate-400 text-xs mt-1">
                          When buyers purchase your harvest, orders will appear here.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <button
                onClick={() => navigate('/farmer/orders')}
                className="w-full mt-6 py-3 rounded-xl bg-slate-50 hover:bg-slate-100 text-sm font-bold text-slate-700 border border-slate-200 transition-colors flex items-center justify-center gap-2 group"
              >
                <span>Manage All Orders & Fulfillment</span>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
