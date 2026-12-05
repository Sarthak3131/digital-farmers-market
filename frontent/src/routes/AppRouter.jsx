import { Routes, Route, Navigate } from "react-router-dom";
import Login from "../pages/auth/Login";
import Signup from "../pages/auth/Signup";
import ForgotPassword from "../pages/auth/ForgotPassword";
import ConsumerHome from "../pages/consumer/ConsumerHome";
import Vegetables from "../pages/consumer/Vegetables";
import Fruits from "../pages/consumer/Fruits";
import Cart from "../pages/consumer/Cart";
import GrainsAndCereals from "../pages/consumer/Grains&Cereals";
import DairyProducts from "../pages/consumer/DairyProducts";
import OrganicPage from "../pages/consumer/Organic";
import SeedsPage from "../pages/consumer/Seeds&Plants";
import SpicesPage from "../pages/consumer/Spices";
import HerbsPage from "../pages/consumer/FreshHerbs";
import ExoticFruits from "../pages/consumer/ExoticFruits";
import Orders from "../pages/consumer/Orders";
import Checkout from "../pages/consumer/Checkout";
import ConsumerProfile from "../pages/consumer/Profile";
import AuctionList from "../pages/consumer/AuctionList";
import AuctionItem from "../components/AuctionItem"; // Premium UI Component
import ProductDetails from "../pages/consumer/ProductDetails";
import Unauthorized from "../pages/error/Unauthorized";
import AdminDashboard from "../pages/admin/AdminDashboard";
import Analytics from "../pages/admin/Analytics";
import Disputes from "../pages/admin/Disputes";
import FarmerVerification from "../pages/admin/FarmerVerification";
import PlatformRevenue from "../pages/admin/PlatformRevenue";
import UserManagement from "../pages/admin/UserManagement";
import AdminLiveMonitor from "../pages/admin/AdminLiveMonitor"; // Imported Monitor
import AdminConfig from "../pages/admin/AdminConfig";
import FarmerLayout from "../pages/farmer/FarmerLayout";
import FarmerDashboard from "../pages/farmer/FarmerDashboard";
import FarmerBidding from "../pages/farmer/FarmerBidding";
import Earnings from "../pages/farmer/Earnings";
import FarmerProfile from "../pages/farmer/Profile";
import Verification from "../pages/farmer/Verification";
import MyProducts from "../pages/farmer/MyProducts";
import AddProduct from "../pages/farmer/AddProduct";
import FarmerOrders from "../pages/farmer/FarmerOrders";
import FarmerBuying from "../pages/farmer/FarmerBuying";
import FarmerSeeds from "../pages/farmer/market/FarmerSeeds";
import FarmerFertilizers from "../pages/farmer/market/FarmerFertilizers";
import FarmerEquipments from "../pages/farmer/market/FarmerEquipments";
import FarmerPesticides from "../pages/farmer/market/FarmerPesticides";
import FarmerCart from "../pages/farmer/market/FarmerCart";
import AllProducts from "../pages/consumer/AllProducts";
import ConsumerLayout from "../layouts/ConsumerLayout";
import ProtectedRoute from "../components/common/ProtectedRoute";
import ScrollToTop from "../components/common/ScrollToTop";
import { CartProvider } from './CartContext';
import { AuthProvider } from '../context/AuthContext';
import { LocationProvider } from '../context/LocationContext';
import GlobalToast from '../components/common/GlobalToast';
import NotFound from '../components/common/NotFound';

export default function AppRouter() {
  return (
    <AuthProvider>
      <CartProvider>
        <LocationProvider>
          <ScrollToTop />
          <GlobalToast />
          <Routes>
            {/* Public Auth Routes */}
            <Route path="/" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />

            {/* Direct convenience aliases */}
            <Route path="/home" element={<Navigate to="/consumer/home" replace />} />
            <Route path="/consumer" element={<Navigate to="/consumer/home" replace />} />
            <Route path="/products" element={<Navigate to="/consumer/products" replace />} />

            {/* Consumer Protected Routes */}
            <Route element={<ProtectedRoute allowedRoles={['consumer', 'admin']} />}>
              <Route element={<ConsumerLayout />}>
                <Route path="/consumer/home" element={<ConsumerHome />} />
                <Route path="/consumer/products" element={<AllProducts />} />
                <Route path="/consumer/vegetables" element={<Vegetables />} />
                <Route path="/consumer/fruits" element={<Fruits />} />
                <Route path="/consumer/grains" element={<GrainsAndCereals />} />
                <Route path="/consumer/dairy" element={<DairyProducts />} />
                <Route path="/consumer/organic" element={<OrganicPage />} />
                <Route path="/consumer/seeds" element={<SeedsPage />} />
                <Route path="/consumer/spices" element={<SpicesPage />} />
                <Route path="/consumer/herbs" element={<HerbsPage />} />
                <Route path="/consumer/exotic" element={<ExoticFruits />} />
                <Route path="/consumer/cart" element={<Cart />} />
                <Route path="/consumer/orders" element={<Orders />} />
                <Route path="/consumer/checkout" element={<Checkout />} />
                <Route path="/consumer/profile" element={<ConsumerProfile />} />
                <Route path="/consumer/auctions" element={<AuctionList />} />
                <Route path="/consumer/auctions/:id" element={<AuctionItem />} />
                <Route path="/consumer/product/:id" element={<ProductDetails />} />
              </Route>
            </Route>

            {/* Unauthorized 403 Route */}
            <Route path="/unauthorized" element={<Unauthorized />} />

            {/* Admin Protected Routes */}
            <Route element={<ProtectedRoute allowedRoles={['admin']} />}>
              <Route path="/admin" element={<AdminDashboard />} />
              <Route path="/admin/dashboard" element={<Navigate to="/admin" replace />} />
              <Route path="/admin/analytics" element={<Analytics />} />
              <Route path="/admin/disputes" element={<Disputes />} />
              <Route path="/admin/farmer-verification" element={<FarmerVerification />} />
              <Route path="/admin/revenue" element={<PlatformRevenue />} />
              <Route path="/admin/users" element={<UserManagement />} />
              <Route path="/admin/live" element={<AdminLiveMonitor />} />
              <Route path="/admin/config" element={<AdminConfig />} />
            </Route>

            {/* Farmer Protected Routes */}
            <Route element={<ProtectedRoute allowedRoles={['farmer', 'admin']} />}>
              <Route path="/farmer" element={<FarmerLayout />}>
                <Route index element={<FarmerDashboard />} />
                <Route path="inventory" element={<Navigate to="/farmer/products" replace />} />
                <Route path="live" element={<FarmerBidding />} />
                <Route path="earnings" element={<Earnings />} />
                <Route path="profile" element={<FarmerProfile />} />
                <Route path="verification" element={<Verification />} />
                <Route path="products" element={<MyProducts />} />
                <Route path="products/new" element={<AddProduct />} />
                <Route path="products/add" element={<Navigate to="/farmer/products/new" replace />} />
                <Route path="orders" element={<FarmerOrders />} />
                <Route path="buy" element={<FarmerBuying />} >
                  <Route path="seeds" element={<FarmerSeeds />} />
                  <Route path="fertilizers" element={<FarmerFertilizers />} />
                  <Route path="equipment" element={<FarmerEquipments />} />
                  <Route path="pesticides" element={<FarmerPesticides />} />
                  <Route path="cart" element={<FarmerCart />} />
                </Route>
              </Route>
            </Route>

            <Route path="*" element={<NotFound />} />
          </Routes>
        </LocationProvider>
      </CartProvider>
    </AuthProvider>
  );
}
