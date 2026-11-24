import React, { useState, useEffect } from 'react';
import { ShoppingCart, Star, Filter, ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useCart } from '../../routes/CartContext';
import productService from '../../services/productService';
import { resolveProductImage } from '../../utils/productImageResolver';

// Import local images
import honeyImg from '../../assets/images/products/organic_honey.jpg';
import coconutOilImg from '../../assets/images/products/coconut_oil.jpg';
import jaggeryImg from '../../assets/images/products/jaggery_powder.jpg';
import brownSugarImg from '../../assets/images/products/brown_sugar.jpg';
import rockSaltImg from '../../assets/images/products/rock_salt.jpg';
import vinegarImg from '../../assets/images/products/apple_cider_vinegar.jpg';
import heroImg from '../../assets/images/products/organic_hero.jpg';

export default function OrganicPage() {
  const navigate = useNavigate();
  const { addToCart } = useCart();

  const defaultOrganic = [
    { id: 701, name: "Organic Honey", price: 400, unit: "500g", img: honeyImg, rating: 5.0 },
    { id: 702, name: "Cold Pressed Coconut Oil", price: 350, unit: "500ml", img: coconutOilImg, rating: 4.8 },
    { id: 703, name: "Jaggery Powder", price: 80, unit: "kg", img: jaggeryImg, rating: 4.9 },
    { id: 704, name: "Organic Brown Sugar", price: 120, unit: "kg", img: brownSugarImg, rating: 4.7 },
    { id: 705, name: "Rock Salt (Himalayan)", price: 60, unit: "packet", img: rockSaltImg, rating: 5.0 },
    { id: 706, name: "Apple Cider Vinegar", price: 450, unit: "bottle", img: vinegarImg, rating: 4.8 },
  ];

  const [products, setProducts] = useState(defaultOrganic);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchOrganic = async () => {
      try {
        const liveItems = await productService.getProducts({ category: "Organic" });
        if (liveItems && liveItems.length > 0) {
          const cleanItems = liveItems.filter(
            item => !/^(STEP-|SEC-|TEST-)/i.test(item.name) && !item.isTest
          );
          const formatted = cleanItems.map(item => ({
            _id: item._id,
            id: item._id,
            name: item.name,
            price: item.price,
            unit: item.unit || "unit",
            img: resolveProductImage(item),
            rating: item.rating || 4.8,
            stock: item.stock,
            seller: item.seller?.name || "Certified Organic Grower",
          }));
          setProducts(formatted);
        }
      } catch (err) {
        console.warn("Using offline fallback organic items", err);
      } finally {
        setLoading(false);
      }
    };
    fetchOrganic();
  }, []);

  return (
    <div className="min-h-screen bg-[#fafaf9] font-sans text-slate-800 pb-12">

      {/* 3D Earthy Background Accents */}
      <div className="fixed inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-20 -left-20 w-[600px] h-[600px] bg-stone-200/40 rounded-full blur-[100px]"></div>
        <div className="absolute top-1/2 right-0 w-[500px] h-[500px] bg-orange-100/40 rounded-full blur-[100px]"></div>
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-6 py-8">

        {/* Header */}
        <div className="flex items-center justify-between mb-12">
          <button onClick={() => navigate(-1)} className="p-3 bg-white rounded-xl shadow-lg hover:shadow-xl hover:scale-105 transition-all text-stone-700">
            <ArrowLeft className="w-6 h-6" />
          </button>
          <h1 className="text-4xl font-black text-transparent bg-clip-text bg-gradient-to-r from-stone-700 to-amber-800">
            Organic Staples
          </h1>
          <button className="p-3 bg-white rounded-xl shadow-lg hover:shadow-xl text-stone-700">
            <Filter className="w-6 h-6" />
          </button>
        </div>

        {/* Featured Hero Card */}
        <div className="mb-16 bg-gradient-to-r from-amber-700 to-stone-600 rounded-[2.5rem] p-8 md:p-12 text-white shadow-2xl relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-64 h-64 bg-white/20 rounded-full blur-3xl transform translate-x-1/2 -translate-y-1/2"></div>
          <div className="relative z-10 grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
            <div>
              <span className="bg-white/20 backdrop-blur-md px-4 py-2 rounded-full text-sm font-bold uppercase tracking-wider mb-4 inline-block">100% Natural</span>
              <h2 className="text-4xl md:text-5xl font-black mb-4 leading-tight">Purity <br />You Can Trust</h2>
              <p className="text-stone-200 text-lg mb-8 max-w-md">Certified organic groceries free from chemicals and preservatives. Good for you, good for the planet.</p>
              <button className="bg-white text-stone-800 px-8 py-3 rounded-2xl font-bold hover:shadow-lg hover:scale-105 transition-all">
                Shop Now
              </button>
            </div>
            <div className="relative h-64 md:h-80 perspective-1000">
              <img
                src={heroImg}
                alt="Organic Jars"
                className="w-full h-full object-contain drop-shadow-[0_20px_50px_rgba(0,0,0,0.3)] transform group-hover:rotate-6 group-hover:scale-110 transition-all duration-700"
              />
            </div>
          </div>
        </div>

        {/* Product Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {products.map((item) => (
            <div key={item.id} className="bg-white rounded-3xl p-4 shadow-xl hover:shadow-2xl hover:-translate-y-2 transition-all duration-300 group">
              <div
                onClick={() => item._id && navigate(`/consumer/product/${item._id}`)}
                className="relative h-64 rounded-2xl overflow-hidden mb-4 bg-stone-50 cursor-pointer"
              >
                <img
                  src={item.img}
                  alt={item.name}
                  className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700"
                  onError={(e) => {
                    e.target.onerror = null;
                    e.target.src = resolveProductImage({ name: item.name, category: "Organic", images: [] });
                  }}
                />
                <div className="absolute top-3 right-3 bg-white/90 backdrop-blur-sm px-3 py-1 rounded-full flex items-center gap-1 shadow-sm">
                  <Star className="w-3 h-3 text-yellow-500 fill-current" />
                  <span className="text-xs font-bold">{item.rating}</span>
                </div>
              </div>

              <div className="px-2 pb-2">
                <h3
                  onClick={() => item._id && navigate(`/consumer/product/${item._id}`)}
                  className="text-xl font-bold text-slate-800 mb-1 hover:text-stone-700 transition-colors cursor-pointer"
                >
                  {item.name}
                </h3>
                <p className="text-slate-400 text-sm mb-4">Chemical Free</p>

                <div className="flex items-center justify-between">
                  <div className="flex items-baseline gap-1">
                    <span className="text-2xl font-black text-stone-700">₹{item.price}</span>
                    <span className="text-sm font-medium text-slate-400">/ {item.unit}</span>
                  </div>
                  <button
                    onClick={() => addToCart(item)}
                    className="bg-slate-900 text-white p-3 rounded-xl hover:bg-stone-600 transition-colors shadow-lg"
                  >
                    <ShoppingCart className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>

      </div>
    </div>
  );
}