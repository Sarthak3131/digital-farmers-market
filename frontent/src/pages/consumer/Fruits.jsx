import React, { useState, useEffect } from 'react';
import { ShoppingCart, Star, Filter, ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useCart } from '../../routes/CartContext';
import productService from '../../services/productService';
import { resolveProductImage } from '../../utils/productImageResolver';

export default function Fruits() {
  const navigate = useNavigate();
  const { addToCart } = useCart();

  const defaultFruits = [
    { id: 201, name: "Kashmiri Apples", price: 180, unit: "kg", img: "https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?q=80&w=600&auto=format&fit=crop", rating: 4.9 },
    { id: 202, name: "Nagpur Oranges", price: 60, unit: "kg", img: "https://images.unsplash.com/photo-1547514701-42782101795e?q=80&w=600&auto=format&fit=crop", rating: 4.7 },
    { id: 203, name: "Strawberries", price: 120, unit: "box", img: "https://images.unsplash.com/photo-1464965911861-746a04b4bca6?q=80&w=600&auto=format&fit=crop", rating: 4.8 },
    { id: 204, name: "Alphonso Mangoes", price: 800, unit: "dozen", img: "https://images.unsplash.com/photo-1553279768-865429fa0078?q=80&w=600&auto=format&fit=crop", rating: 5.0 },
    { id: 205, name: "Bananas", price: 40, unit: "dozen", img: "https://images.unsplash.com/photo-1603833665858-e61d17a86224?q=80&w=600&auto=format&fit=crop", rating: 4.6 },
    { id: 206, name: "Pomegranates", price: 150, unit: "kg", img: "https://upload.wikimedia.org/wikipedia/commons/thumb/c/c5/Pomegranate_fruit_and_seeds.jpg/640px-Pomegranate_fruit_and_seeds.jpg", rating: 4.8 },
  ];

  const [products, setProducts] = useState(defaultFruits);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchFruits = async () => {
      try {
        const liveItems = await productService.getProducts({ category: "Fruits" });
        if (liveItems && liveItems.length > 0) {
          const cleanItems = liveItems.filter(
            item => !/^(STEP-|SEC-|TEST-)/i.test(item.name) && !item.isTest
          );
          const formatted = cleanItems.map(item => ({
            _id: item._id,
            id: item._id,
            name: item.name,
            price: item.price,
            unit: item.unit || "kg",
            img: resolveProductImage(item),
            rating: item.rating || 4.8,
            stock: item.stock,
            seller: item.seller?.name || "Local Farmer",
          }));
          setProducts(formatted);
        }
      } catch (err) {
        console.warn("Using offline fallback fruits", err);
      } finally {
        setLoading(false);
      }
    };
    fetchFruits();
  }, []);

  return (
    <div className="min-h-screen bg-[#fff7f0] font-sans text-slate-800 pb-12">

      {/* 3D Orange Background Accents */}
      <div className="fixed inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-20 -left-20 w-[600px] h-[600px] bg-orange-200/40 rounded-full blur-[100px]"></div>
        <div className="absolute top-1/2 right-0 w-[500px] h-[500px] bg-red-200/40 rounded-full blur-[100px]"></div>
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-6 py-8">

        {/* Header */}
        <div className="flex items-center justify-between mb-12">
          <button onClick={() => navigate(-1)} className="p-3 bg-white rounded-xl shadow-lg hover:shadow-xl hover:scale-105 transition-all text-orange-600">
            <ArrowLeft className="w-6 h-6" />
          </button>
          <h1 className="text-4xl font-black text-transparent bg-clip-text bg-gradient-to-r from-orange-600 to-red-500">
            Juicy Fruits
          </h1>
          <button className="p-3 bg-white rounded-xl shadow-lg hover:shadow-xl text-orange-600">
            <Filter className="w-6 h-6" />
          </button>
        </div>

        {/* Featured Hero Card */}
        <div className="mb-16 bg-gradient-to-r from-orange-500 to-red-500 rounded-[2.5rem] p-8 md:p-12 text-white shadow-2xl relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-64 h-64 bg-white/20 rounded-full blur-3xl transform translate-x-1/2 -translate-y-1/2"></div>
          <div className="relative z-10 grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
            <div>
              <span className="bg-white/20 backdrop-blur-md px-4 py-2 rounded-full text-sm font-bold uppercase tracking-wider mb-4 inline-block">Summer Special</span>
              <h2 className="text-4xl md:text-5xl font-black mb-4 leading-tight">Sweet & <br />Naturally Ripened</h2>
              <p className="text-orange-100 text-lg mb-8 max-w-md">Taste the sunshine in every bite. Our fruits are tree-ripened and picked at the peak of sweetness.</p>
              <button className="bg-white text-orange-600 px-8 py-3 rounded-2xl font-bold hover:shadow-lg hover:scale-105 transition-all">
                Shop Now
              </button>
            </div>
            <div className="relative h-64 md:h-80 perspective-1000">
              <img
                src="https://images.unsplash.com/photo-1619546813926-a78fa6372cd2?q=80&w=600&auto=format&fit=crop"
                alt="Fruit Basket"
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
                className="relative h-64 rounded-2xl overflow-hidden mb-4 bg-orange-50 cursor-pointer"
              >
                <img
                  src={item.img}
                  alt={item.name}
                  className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700"
                  onError={(e) => {
                    e.target.onerror = null;
                    e.target.src = resolveProductImage({ name: item.name, category: "Fruits", images: [] });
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
                  className="text-xl font-bold text-slate-800 mb-1 hover:text-orange-600 transition-colors cursor-pointer"
                >
                  {item.name}
                </h3>
                <p className="text-slate-400 text-sm mb-4">Orchard Fresh</p>

                <div className="flex items-center justify-between">
                  <div className="flex items-baseline gap-1">
                    <span className="text-2xl font-black text-orange-600">₹{item.price}</span>
                    <span className="text-sm font-medium text-slate-400">/ {item.unit}</span>
                  </div>
                  <button
                    onClick={() => addToCart(item)}
                    className="bg-slate-900 text-white p-3 rounded-xl hover:bg-orange-600 transition-colors shadow-lg"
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