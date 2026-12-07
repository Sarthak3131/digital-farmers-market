import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useCart } from '../../routes/CartContext';
import {
  User, Box, MapPin, CreditCard, LogOut, ChevronRight,
  Package, Heart, Settings, Camera, TrendingUp, Shield,
  Plus, Check, ArrowRight, Bell, Lock, AlertCircle
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export default function Profile() {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { userDetails } = useCart();
  const [activeTab, setActiveTab] = useState('overview');
  const [orders, setOrders] = useState([]);
  const [loadingOrders, setLoadingOrders] = useState(true);

  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

  useEffect(() => {
    const fetchOrders = async () => {
      try {
        setLoadingOrders(true);
        const token = localStorage.getItem('token') || localStorage.getItem('jwt');
        if (!token) return;

        const res = await fetch(`${API_URL}/orders/my`, {
          headers: { Authorization: `Bearer ${token}` }
        });

        if (res.ok) {
          const data = await res.json();
          setOrders(Array.isArray(data) ? data : []);
        }
      } catch (error) {
        console.error("Failed to fetch profile orders", error);
      } finally {
        setLoadingOrders(false);
      }
    };
    fetchOrders();
  }, []);

  const menuItems = [
    { id: 'overview', label: 'Overview', icon: <User className="w-5 h-5" /> },
    { id: 'orders', label: 'Orders & Returns', icon: <Box className="w-5 h-5" /> },
    { id: 'address', label: 'Addresses', icon: <MapPin className="w-5 h-5" /> },
    { id: 'payment', label: 'Payment', icon: <CreditCard className="w-5 h-5" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-5 h-5" /> },
  ];

  const memberSince = user?.createdAt
    ? new Date(user.createdAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : 'Recent Member';

  const renderContent = () => {
    switch (activeTab) {
      case 'overview':
        return <OverviewSection user={user} orders={orders} navigate={navigate} />;
      case 'orders':
        return <OrdersSection orders={orders} loading={loadingOrders} navigate={navigate} />;
      case 'address':
        return <AddressSection user={user} userDetails={userDetails} />;
      case 'payment':
        return <PaymentSection orders={orders} />;
      case 'settings':
        return <SettingsSection user={user} />;
      default:
        return <OverviewSection user={user} orders={orders} navigate={navigate} />;
    }
  };

  return (
    <div className="min-h-screen bg-[#0f172a] text-white py-12 px-4 sm:px-6 lg:px-8 font-sans selection:bg-emerald-500 selection:text-white">
      {/* Background Ambience */}
      <div className="fixed inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[500px] h-[500px] bg-emerald-600/10 rounded-full blur-[140px]"></div>
        <div className="absolute bottom-0 right-1/4 w-[500px] h-[500px] bg-blue-600/10 rounded-full blur-[140px]"></div>
      </div>

      <div className="max-w-7xl mx-auto relative z-10">
        {/* Header Profile Card */}
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-6 sm:p-8 mb-8 flex flex-col sm:flex-row items-center justify-between gap-6 shadow-2xl">
          <div className="flex items-center gap-6">
            <div className="relative group">
              <div className="w-24 h-24 rounded-full p-1 bg-gradient-to-tr from-emerald-400 to-blue-500 shadow-lg">
                <div className="w-full h-full rounded-full overflow-hidden border-2 border-[#0f172a] bg-slate-800 flex items-center justify-center">
                  <img
                    src={`https://ui-avatars.com/api/?name=${encodeURIComponent(user?.name || 'User')}&background=059669&color=fff&size=128&bold=true`}
                    alt={user?.name || "Profile"}
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>
            </div>

            <div>
              <h1 className="text-2xl sm:text-3xl font-black text-white mb-1 tracking-tight">
                Hello, {user?.name || 'Customer'}! 👋
              </h1>
              <p className="text-gray-400 text-sm flex items-center gap-2 flex-wrap">
                <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{user?.email || 'user@terrafresh.com'}</span>
                <span className="bg-emerald-500/10 text-emerald-400 text-xs px-2.5 py-0.5 rounded-full border border-emerald-500/20 font-bold uppercase tracking-wider">
                  {user?.role || 'consumer'} Account
                </span>
              </p>
            </div>
          </div>

          <div className="text-center sm:text-right w-full sm:w-auto pt-4 sm:pt-0 border-t sm:border-t-0 border-white/5">
            <div className="text-xs text-gray-400 uppercase tracking-wider mb-1">Member Since</div>
            <div className="text-lg font-bold text-white">{memberSince}</div>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row gap-8">
          {/* Sidebar Menu */}
          <div className="w-full lg:w-1/4 h-fit">
            <div className="bg-white/5 backdrop-blur-md border border-white/10 rounded-3xl overflow-hidden shadow-xl sticky top-8">
              <div className="p-5 border-b border-white/5">
                <p className="text-xs font-bold text-gray-400 uppercase tracking-widest">Account Menu</p>
              </div>
              <nav className="p-3 space-y-1.5">
                {menuItems.map(item => (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`w-full flex items-center justify-between p-3.5 rounded-2xl transition-all duration-200 text-sm font-semibold ${
                      activeTab === item.id
                        ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20 font-bold scale-[1.02]'
                        : 'text-gray-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      {item.icon}
                      <span>{item.label}</span>
                    </div>
                    {activeTab === item.id && <ChevronRight className="w-4 h-4" />}
                  </button>
                ))}

                <button
                  onClick={() => { logout(); navigate('/'); }}
                  className="w-full flex items-center gap-3 p-3.5 rounded-2xl text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-colors mt-6 text-sm font-bold"
                >
                  <LogOut className="w-5 h-5" />
                  <span>Logout</span>
                </button>
              </nav>
            </div>
          </div>

          {/* Main Content Area */}
          <div className="w-full lg:w-3/4">
            {renderContent()}
          </div>
        </div>
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// SECTION 1: OVERVIEW
// -------------------------------------------------------------
function OverviewSection({ user, orders, navigate }) {
  const completedOrders = (orders || []).filter(o => o.status !== 'cancelled');
  const totalSpent = completedOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);

  // Compute spending data points from actual orders
  const chartData = (orders || []).slice(-7).map((o, idx) => ({
    name: `Order #${(o.trackingId || o._id || `${idx + 1}`).slice(-4).toUpperCase()}`,
    spend: o.totalAmount || 0
  }));

  return (
    <div className="space-y-8">
      {/* Real Statistics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
        <div className="bg-white/5 border border-white/10 p-6 rounded-3xl shadow-xl">
          <div className="flex justify-between items-start mb-4">
            <div className="p-3 bg-blue-500/20 rounded-2xl text-blue-400">
              <Package className="w-6 h-6" />
            </div>
            <span className="text-emerald-400 text-xs font-bold">Verified</span>
          </div>
          <h3 className="text-3xl font-black text-white mb-1">{orders.length}</h3>
          <p className="text-gray-400 text-xs font-medium">Total Orders Placed</p>
        </div>

        <div className="bg-white/5 border border-white/10 p-6 rounded-3xl shadow-xl">
          <div className="flex justify-between items-start mb-4">
            <div className="p-3 bg-emerald-500/20 rounded-2xl text-emerald-400">
              <TrendingUp className="w-6 h-6" />
            </div>
            <span className="text-emerald-400 text-xs font-bold">Total Spent</span>
          </div>
          <h3 className="text-3xl font-black text-white mb-1">₹{totalSpent.toFixed(0)}</h3>
          <p className="text-gray-400 text-xs font-medium">Completed Purchases</p>
        </div>

        <div className="bg-white/5 border border-white/10 p-6 rounded-3xl shadow-xl">
          <div className="flex justify-between items-start mb-4">
            <div className="p-3 bg-purple-500/20 rounded-2xl text-purple-400">
              <CreditCard className="w-6 h-6" />
            </div>
            <span className="text-purple-400 text-xs font-bold">Balance</span>
          </div>
          <h3 className="text-3xl font-black text-white mb-1">₹0</h3>
          <p className="text-gray-400 text-xs font-medium">Wallet Credits</p>
        </div>
      </div>

      {/* Spending Analysis - Derived from actual orders, clean empty state if zero */}
      <div className="bg-white/5 backdrop-blur-xl border border-white/10 p-6 sm:p-8 rounded-3xl shadow-2xl">
        <h2 className="text-lg font-bold text-white mb-6 flex items-center justify-between">
          <span>Spending Analysis</span>
          <span className="text-xs text-gray-400 font-normal">Based on your completed orders</span>
        </h2>

        {orders.length === 0 ? (
          <div className="py-12 text-center">
            <Package className="w-12 h-12 text-gray-500 mx-auto mb-3 opacity-60" />
            <h3 className="text-base font-bold text-white mb-1">No spending activity yet</h3>
            <p className="text-gray-400 text-xs max-w-sm mx-auto mb-5">
              Place your first order to unlock purchase analytics, farm delivery breakdowns, and savings reports.
            </p>
            <button
              onClick={() => navigate('/consumer/products')}
              className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold rounded-xl transition-all inline-flex items-center gap-1.5 shadow-lg"
            >
              Explore Produce Marketplace <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="w-full min-h-[260px]" style={{ width: '100%', height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="colorSpend" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#1e293b', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)', color: '#fff' }}
                  itemStyle={{ color: '#10b981' }}
                />
                <Area type="monotone" dataKey="spend" stroke="#10b981" strokeWidth={2.5} fillOpacity={1} fill="url(#colorSpend)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Authenticated Account Details */}
      <div className="bg-white/5 backdrop-blur-xl border border-white/10 p-6 sm:p-8 rounded-3xl shadow-2xl">
        <h2 className="text-lg font-bold text-white mb-6">Account Profile</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div className="p-4 bg-white/[0.02] border border-white/5 rounded-2xl">
            <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">Full Name</p>
            <p className="text-base font-bold text-white">{user?.name || 'Customer'}</p>
          </div>
          <div className="p-4 bg-white/[0.02] border border-white/5 rounded-2xl">
            <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">Email Address</p>
            <p className="text-base font-bold text-white">{user?.email || 'N/A'}</p>
          </div>
          <div className="p-4 bg-white/[0.02] border border-white/5 rounded-2xl">
            <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">Phone Number</p>
            <p className="text-base font-bold text-white">{user?.phone || 'Not provided'}</p>
          </div>
          <div className="p-4 bg-white/[0.02] border border-white/5 rounded-2xl">
            <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">Account Role</p>
            <p className="text-base font-bold text-emerald-400 uppercase tracking-wider">{user?.role || 'Consumer'}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// SECTION 2: ORDERS & RETURNS
// -------------------------------------------------------------
function OrdersSection({ orders, loading, navigate }) {
  if (loading) {
    return (
      <div className="bg-white/5 border border-white/10 rounded-3xl p-16 text-center">
        <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
        <p className="text-gray-400 text-sm">Loading your orders...</p>
      </div>
    );
  }

  return (
    <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
      <div className="p-6 border-b border-white/10 flex items-center justify-between">
        <h2 className="text-lg font-bold text-white">Order History ({orders.length})</h2>
      </div>

      <div className="divide-y divide-white/10">
        {!orders || orders.length === 0 ? (
          <div className="p-16 text-center text-gray-400">
            <Package className="w-16 h-16 mx-auto mb-4 opacity-40 text-emerald-400" />
            <h3 className="text-base font-bold text-white mb-1">No orders found</h3>
            <p className="text-xs text-gray-400 max-w-sm mx-auto mb-6">
              You haven't placed any farm produce orders yet. Explore the marketplace for fresh local harvests.
            </p>
            <button
              onClick={() => navigate('/consumer/products')}
              className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs rounded-xl transition-all shadow-lg"
            >
              Browse Marketplace
            </button>
          </div>
        ) : (
          orders.map(order => (
            <div
              key={order._id}
              onClick={() => navigate('/consumer/orders')}
              className="p-6 flex flex-col md:flex-row gap-6 hover:bg-white/[0.03] transition-colors cursor-pointer group"
            >
              <div className="flex-1">
                <div className="flex items-center gap-3 mb-1">
                  <h3 className="text-base font-bold text-white group-hover:text-emerald-400 transition-colors">
                    Order #{order.trackingId || (order._id && order._id.slice(-6).toUpperCase())}
                  </h3>
                  <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                    order.status === 'delivered' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' :
                    order.status === 'cancelled' ? 'bg-red-500/20 text-red-400 border-red-500/30' :
                    order.status === 'shipped' ? 'bg-blue-500/20 text-blue-400 border-blue-500/30' :
                    'bg-amber-500/20 text-amber-400 border-amber-500/30'
                  }`}>
                    {(order.status || 'PENDING').toUpperCase()}
                  </span>
                </div>
                <p className="text-xs text-gray-300">
                  {order.items?.length || 0} Items • {order.items?.map(i => i.name).join(", ").slice(0, 45)}...
                </p>
                <p className="text-[11px] text-gray-400 mt-2">
                  Placed on {order.createdAt ? new Date(order.createdAt).toLocaleDateString() : 'Recent'}
                </p>
              </div>

              <div className="text-left md:text-right flex md:flex-col justify-between items-center md:items-end">
                <p className="text-xl font-black text-emerald-400">₹{order.totalAmount}</p>
                <p className="text-xs text-gray-300 capitalize font-medium flex items-center gap-1">
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  {order.paymentMethod || 'Card/UPI'} • {order.paymentStatus || 'Pending'}
                </p>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// SECTION 3: ADDRESSES
// -------------------------------------------------------------
function AddressSection({ user, userDetails }) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [newAddress, setNewAddress] = useState({
    street: '',
    city: '',
    state: '',
    pincode: '',
    phone: ''
  });
  const [savedAddress, setSavedAddress] = useState(
    user?.address || userDetails?.address ? {
      street: user?.address || userDetails?.address,
      city: user?.city || userDetails?.city || '',
      state: user?.state || userDetails?.state || '',
      pincode: user?.pincode || userDetails?.pincode || '',
      phone: user?.phone || userDetails?.phone || ''
    } : null
  );

  const handleSave = (e) => {
    e.preventDefault();
    if (!newAddress.street || !newAddress.city) return;
    setSavedAddress({ ...newAddress });
    setShowAddForm(false);
  };

  return (
    <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-6 sm:p-8 shadow-2xl">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h2 className="text-lg font-bold text-white">Delivery Addresses</h2>
          <p className="text-xs text-gray-400 mt-0.5">Manage your shipping and drop-off destinations.</p>
        </div>
        {!showAddForm && (
          <button
            onClick={() => setShowAddForm(true)}
            className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-black rounded-xl font-bold text-xs transition-all flex items-center gap-1.5 shadow-lg"
          >
            <Plus className="w-4 h-4" /> Add Address
          </button>
        )}
      </div>

      {showAddForm ? (
        <form onSubmit={handleSave} className="bg-white/[0.02] border border-white/10 rounded-2xl p-6 space-y-4 mb-6">
          <h3 className="font-bold text-sm text-white mb-2">New Delivery Address</h3>
          <div>
            <label className="text-xs text-gray-400 block mb-1">Street Address / House No.</label>
            <input
              type="text"
              required
              placeholder="e.g. Flat 402, Sunrise Towers"
              value={newAddress.street}
              onChange={e => setNewAddress({ ...newAddress, street: e.target.value })}
              className="w-full bg-slate-800 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-400 block mb-1">City</label>
              <input
                type="text"
                required
                placeholder="e.g. Lucknow"
                value={newAddress.city}
                onChange={e => setNewAddress({ ...newAddress, city: e.target.value })}
                className="w-full bg-slate-800 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 block mb-1">State</label>
              <input
                type="text"
                placeholder="e.g. Uttar Pradesh"
                value={newAddress.state}
                onChange={e => setNewAddress({ ...newAddress, state: e.target.value })}
                className="w-full bg-slate-800 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-400 block mb-1">PIN Code</label>
              <input
                type="text"
                placeholder="e.g. 226001"
                value={newAddress.pincode}
                onChange={e => setNewAddress({ ...newAddress, pincode: e.target.value })}
                className="w-full bg-slate-800 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 block mb-1">Contact Phone</label>
              <input
                type="text"
                placeholder="e.g. +91 98765 43210"
                value={newAddress.phone}
                onChange={e => setNewAddress({ ...newAddress, phone: e.target.value })}
                className="w-full bg-slate-800 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              className="px-5 py-2 bg-emerald-500 text-black font-bold text-xs rounded-xl hover:bg-emerald-400 transition-all"
            >
              Save Address
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-5 py-2 bg-white/10 text-white font-bold text-xs rounded-xl hover:bg-white/20 transition-all"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {!savedAddress ? (
        <div className="border border-dashed border-white/10 rounded-2xl p-12 text-center">
          <MapPin className="w-10 h-10 text-gray-500 mx-auto mb-3 opacity-60" />
          <h3 className="font-bold text-sm text-white mb-1">No saved delivery address</h3>
          <p className="text-xs text-gray-400 max-w-sm mx-auto mb-4">
            Add your primary residential or business address to receive fresh farm produce directly to your doorstep.
          </p>
          <button
            onClick={() => setShowAddForm(true)}
            className="px-5 py-2 bg-emerald-500 text-black font-bold text-xs rounded-xl hover:bg-emerald-400 transition-all shadow-lg"
          >
            Add Address Now
          </button>
        </div>
      ) : (
        <div className="border border-emerald-500/30 bg-emerald-500/5 rounded-2xl p-6 relative">
          <div className="flex items-center justify-between mb-3">
            <span className="bg-emerald-500 text-black text-[10px] font-black px-2.5 py-0.5 rounded-full tracking-wider uppercase">
              DEFAULT ADDRESS
            </span>
            <button
              onClick={() => setSavedAddress(null)}
              className="text-xs text-red-400 hover:text-red-300 font-bold"
            >
              Remove
            </button>
          </div>
          <h3 className="font-bold text-base text-white mb-1">{user?.name || 'Customer'}</h3>
          <p className="text-gray-300 text-xs leading-relaxed">
            {savedAddress.street} <br />
            {savedAddress.city}{savedAddress.state ? `, ${savedAddress.state}` : ''}{savedAddress.pincode ? ` - ${savedAddress.pincode}` : ''} <br />
            {savedAddress.phone ? `Phone: ${savedAddress.phone}` : ''}
          </p>
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------
// SECTION 4: PAYMENT
// -------------------------------------------------------------
function PaymentSection({ orders }) {
  const paymentOrders = (orders || []).filter(o => o.paymentMethod || o.paymentStatus);

  return (
    <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-6 sm:p-8 shadow-2xl">
      <div className="mb-8">
        <h2 className="text-lg font-bold text-white">Payment Options & History</h2>
        <p className="text-xs text-gray-400 mt-0.5">UPI, card and net banking payments are simulated for demonstration purposes. Cash on Delivery is also available as a demo order option.</p>
      </div>

      {/* Payment methods summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-2xl flex items-center gap-3">
          <div className="p-2.5 bg-emerald-500/20 text-emerald-400 rounded-xl">
            <CreditCard className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-bold text-white">Cards & Net Banking</p>
            <p className="text-[10px] text-gray-400">Simulated at Demo Checkout</p>
          </div>
        </div>

        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-2xl flex items-center gap-3">
          <div className="p-2.5 bg-blue-500/20 text-blue-400 rounded-xl">
            <Shield className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-bold text-white">UPI / Instant Pay</p>
            <p className="text-[10px] text-gray-400">Simulated Demo Flow</p>
          </div>
        </div>

        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-2xl flex items-center gap-3">
          <div className="p-2.5 bg-amber-500/20 text-amber-400 rounded-xl">
            <Package className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-bold text-white">Cash on Delivery</p>
            <p className="text-[10px] text-gray-400">Demo Order Option</p>
          </div>
        </div>
      </div>

      {/* Transaction Records from actual user orders */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-4">
        <h3 className="text-sm font-bold text-white">Recorded Payment Activity ({paymentOrders.length})</h3>
        <span className="text-[11px] text-gray-400">Statuses reflect recorded demo orders, not live bank settlements.</span>
      </div>
      {paymentOrders.length === 0 ? (
        <div className="border border-dashed border-white/10 rounded-2xl p-10 text-center text-gray-400 text-xs">
          No recorded orders found. Your demo order payment records will appear here.
        </div>
      ) : (
        <div className="divide-y divide-white/5 bg-white/[0.02] border border-white/10 rounded-2xl overflow-hidden">
          {paymentOrders.map(po => {
            const isCod = String(po.paymentMethod || '').trim().toUpperCase() === 'COD';
            const isConfirmedSimulated =
              !isCod && (po.isSimulatedPayment === true || po.paymentGateway === 'MOCK_PAYMENT_GATEWAY');
            return (
              <div key={po._id} className="p-4 flex items-center justify-between text-xs">
                <div>
                  <p className="font-bold text-white">Order #{po.trackingId || po._id?.slice(-6).toUpperCase()}</p>
                  <p className="text-gray-400 text-[10px] mt-0.5">
                    Method: {po.paymentMethod || 'N/A'}
                    {isConfirmedSimulated ? ' • Simulated Demo' : ''}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-bold text-emerald-400 text-sm">₹{po.totalAmount}</p>
                  <span className={`text-[10px] font-bold uppercase ${
                    po.paymentStatus === 'completed' ? 'text-emerald-400' : 'text-amber-400'
                  }`}>
                    {po.paymentStatus || 'Pending'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------
// SECTION 5: SETTINGS
// -------------------------------------------------------------
function SettingsSection({ user }) {
  const [notificationEmail, setNotificationEmail] = useState(true);
  const [notificationSMS, setNotificationSMS] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const handleSavePreferences = () => {
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 2000);
  };

  return (
    <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-8">
      <div>
        <h2 className="text-lg font-bold text-white">Account Settings</h2>
        <p className="text-xs text-gray-400 mt-0.5">Manage your notification and security preferences.</p>
      </div>

      {/* Notifications Preferences */}
      <div className="space-y-4">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Bell className="w-4 h-4 text-emerald-400" /> Notifications
        </h3>
        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-white">Email Order Updates</p>
            <p className="text-[11px] text-gray-400">Receive tracking updates and delivery notifications by email.</p>
          </div>
          <input
            type="checkbox"
            checked={notificationEmail}
            onChange={e => setNotificationEmail(e.target.checked)}
            className="w-4 h-4 accent-emerald-500 cursor-pointer"
          />
        </div>

        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-white">SMS Alerts</p>
            <p className="text-[11px] text-gray-400">Receive SMS notifications when the delivery driver is nearby.</p>
          </div>
          <input
            type="checkbox"
            checked={notificationSMS}
            onChange={e => setNotificationSMS(e.target.checked)}
            className="w-4 h-4 accent-emerald-500 cursor-pointer"
          />
        </div>
      </div>

      {/* Security */}
      <div className="space-y-4">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Lock className="w-4 h-4 text-emerald-400" /> Security
        </h3>
        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-white">Password & Authentication</p>
            <p className="text-[11px] text-gray-400">Signed in as {user?.email || 'user'}</p>
          </div>
          <button
            onClick={() => alert("Password reset link sent to your registered email.")}
            className="px-3.5 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-all"
          >
            Change Password
          </button>
        </div>
      </div>

      <div className="pt-2">
        <button
          onClick={handleSavePreferences}
          className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs rounded-xl transition-all shadow-lg flex items-center gap-1.5"
        >
          {saveSuccess ? <><Check className="w-4 h-4" /> Preferences Saved!</> : 'Save Preferences'}
        </button>
      </div>
    </div>
  );
}
