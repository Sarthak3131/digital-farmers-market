import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { TrendingUp, Clock, CheckCircle2, AlertCircle, RotateCcw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import orderService from '../../services/orderService';
import productService from '../../services/productService';
import {
  computeFarmerMetrics,
  computeWeeklyRevenueTrend,
  fetchFarmerPortfolioSnapshot,
} from '../../utils/farmerAnalytics';

export default function Earnings() {
  const { user } = useAuth();
  const [orders, setOrders] = useState([]);
  const [productIds, setProductIds] = useState([]);
  const [dataAvailability, setDataAvailability] = useState({
    productsOk: false,
    ordersOk: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const mountedRef = useRef(true);
  const fetchIdRef = useRef(0);

  const farmerId = user?._id || user?.id;

  const fetchEarningsData = useCallback(async () => {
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
        setProductIds(snapshot.products.map((p) => p._id));
      } else {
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
      console.error('Failed to fetch earnings:', err);
      setOrders([]);
      setProductIds([]);
      setDataAvailability({ productsOk: false, ordersOk: false });
      setError('Unable to load authoritative earnings data. Please try again.');
    } finally {
      if (mountedRef.current && fetchIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void fetchEarningsData();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchEarningsData]);

  const metrics = useMemo(() => {
    return computeFarmerMetrics(orders, farmerId, productIds);
  }, [orders, farmerId, productIds]);

  const chartData = useMemo(() => {
    return computeWeeklyRevenueTrend(orders, farmerId, productIds);
  }, [orders, farmerId, productIds]);

  const hasAnyWeeklyRevenue = useMemo(() => {
    return chartData.some((d) => d.revenue > 0);
  }, [chartData]);

  if (loading) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 font-sans max-w-7xl mx-auto space-y-6">
        <div className="h-20 bg-slate-200/60 rounded-2xl animate-pulse"></div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
          <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
          <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse"></div>
        </div>
        <div className="h-96 bg-white rounded-3xl border border-slate-200 animate-pulse"></div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 font-sans text-slate-800 max-w-7xl mx-auto space-y-8">
      <div>
        <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
          Earnings & Farm Revenue
        </h1>
        <p className="text-slate-500 text-sm mt-1">
          Order revenue tracker for recorded order values, pending order revenue, and produce sales.
        </p>
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2 mt-3 inline-block">
          Revenue figures represent recorded order values in this demo environment, not actual bank payouts.
        </p>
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
                {dataAvailability.ordersOk
                  ? 'Partial earnings sync warning'
                  : 'Unable to load earnings ledger'}
              </p>
              <p className="text-amber-800">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void fetchEarningsData()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-200 hover:bg-amber-300 text-amber-950 rounded-lg font-bold text-xs transition-colors shrink-0 self-start sm:self-auto cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {!dataAvailability.ordersOk ? (
        <div className="bg-white rounded-3xl border border-rose-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Earnings Data Unavailable</h2>
            <p className="text-sm text-slate-600 mt-1">
              {error || 'Customer orders could not be loaded to compute your farm earnings.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchEarningsData()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Retry Loading Earnings
          </button>
        </div>
      ) : (
        <>
          {/* Stats Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Total Settled */}
            <div className="bg-white p-6 rounded-2xl border border-emerald-200 shadow-xs">
              <p className="text-xs text-emerald-700 font-bold uppercase tracking-wider mb-1 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Recorded Revenue
              </p>
              <h3 className="text-3xl font-black text-emerald-950 mt-1">
                ₹{metrics.settledRevenue.toLocaleString('en-IN')}
              </h3>
              <p className="text-xs text-emerald-700 font-medium mt-2">
                {metrics.deliveredOrdersCount} orders delivered & marked paid
              </p>
            </div>

            {/* Pending Receivables */}
            <div className="bg-white p-6 rounded-2xl border border-amber-200 shadow-xs">
              <p className="text-xs text-amber-700 font-bold uppercase tracking-wider mb-1 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-amber-600" /> Pending Order Revenue
              </p>
              <h3 className="text-3xl font-black text-amber-950 mt-1">
                ₹{metrics.pendingRevenue.toLocaleString('en-IN')}
              </h3>
              <p className="text-xs text-amber-700 font-medium mt-2">
                {metrics.activeFulfillmentCount} orders in preparation/transit
              </p>
            </div>

            {/* Gross Farm Value */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
              <p className="text-xs text-slate-700 font-bold uppercase tracking-wider mb-1 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-blue-600" /> Gross Produce Sales
              </p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                ₹{metrics.grossRevenue.toLocaleString('en-IN')}
              </h3>
              <p className="text-xs text-slate-500 font-medium mt-2">
                {metrics.totalFarmerOrders} total customer orders received
              </p>
            </div>
          </div>

          {/* Main Chart */}
          <div className="bg-white p-6 sm:p-8 rounded-3xl shadow-xs border border-slate-200">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-6">
              <div>
                <h3 className="text-lg font-bold text-slate-900">7-Day Trajectory</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Authentic daily sales volume from orders containing your produce.
                </p>
              </div>
              <span className="self-start sm:self-auto text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full">
                Real Order Timestamps
              </span>
            </div>

            <div className="h-[320px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="earningsRevenueGrad" x1="0" y1="0" x2="0" y2="1">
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
                    formatter={(val) => [`₹${Number(val).toLocaleString('en-IN')}`, 'Gross Produce Sales']}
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
                    fill="url(#earningsRevenueGrad)"
                    dot={{ r: 4, fill: '#10b981', strokeWidth: 2, stroke: '#ffffff' }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            {!hasAnyWeeklyRevenue && (
              <p className="text-xs text-slate-400 text-center py-3 bg-slate-50 rounded-xl mt-4">
                No sales recorded over the last 7 calendar days. Delivered and active orders will plot automatically.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
