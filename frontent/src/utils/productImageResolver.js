// Centralized Product Image Resolver for TerraFresh
// Automatically matches products to exact identity-matched assets
// and avoids generic placeholder reuse (e.g. salad image for all products).

// --- Local Vegetable Assets ---
import RomaTomatoes from '../assets/images/RomaTomatoes.jpg';
import RedOnions from '../assets/images/Red Onions.jpg';
import Potato from '../assets/images/potatoes.jpg';
import NewPotatoes from '../assets/images/New Potatoes.jpg';
import Carrots from '../assets/images/Carrots.jpg';
import BellPaper from '../assets/images/BellPaper.jpg';
import BitterGourd from '../assets/images/Bitter Gourd.jpg';
import Cauliflower from '../assets/images/Cauliflower.jpg';
import Okra from '../assets/images/Okra.jpg';
import PurpleEggplant from '../assets/images/PurpleEggplant.jpg';
import GreenBeans from '../assets/images/GreenBeans.jpg';
import Ginger from '../assets/images/Ginger.jpg';
import Garlic from '../assets/images/Garlic.jpg';
import BabySpanich from '../assets/images/BabySpanich.jpg';
import Coriander from '../assets/images/Coriander.jpg';
import Chili from '../assets/images/Chili.jpg';
import Cucumber from '../assets/images/cucumbers.jpg';
import Cabbage from '../assets/images/cabbages.jpg';
import SweetCorn from '../assets/images/sweetcorn.jpg';
import Beetroot from '../assets/images/Beetroot.jpg';
import Radish from '../assets/images/Radish.jpg';
import RidgeGourd from '../assets/images/Ridge Gourd.jpg';
import SpringOnion from '../assets/images/Spring Onion.jpg';
import Pumpkin from '../assets/images/Pumpkin.jpg';
import Mushrooms from '../assets/images/Mushrooms.jpg';
import Yam from '../assets/images/Yam.jpg';
import Taro from '../assets/images/Taro.jpg';
import Asparagus from '../assets/images/Asparagus.jpg';
import Artichoke from '../assets/images/Artichoke.jpg';
import Celery from '../assets/images/Celery.jpg';
import Leeks from '../assets/images/Leeks.jpg';
import Kale from '../assets/images/Kale.jpg';
import Turnip from '../assets/images/Turnip.jpg';
import Watercress from '../assets/images/Watercress.jpg';
import MustardGreens from '../assets/images/Mustard Greens.jpg';
import CollardGreens from '../assets/images/Collard Greens.jpg';
import Endive from '../assets/images/Endive.jpg';
import Fennel from '../assets/images/Fennel.jpg';
import Horseradish from '../assets/images/Horseradish.jpg';
import Kohlrabi from '../assets/images/Kohlrabi.jpg';
import Lettuce from '../assets/images/Lettuce.jpg';
import SnowPeas from '../assets/images/Snow Peas.jpg';
import Arugula from '../assets/images/Arugula.jpg';

// --- Local Specialized Product Assets ---
import Zucchini from '../assets/images/products/zucchini.jpg';
import RawBanana from '../assets/images/products/raw_banana.jpg';
import Drumstick from '../assets/images/products/drumstick.jpg';
import ClusterBeans from '../assets/images/products/cluster_beans.jpg';
import SnakeGourd from '../assets/images/products/snake_gourd.jpg';
import PointedGourd from '../assets/images/products/pointed_gourd.jpg';
import Bananas from '../assets/Bananas.jpg';
import Pomegranate from '../assets/Pomegranate.jpg';

// --- Dairy ---
import MilkImg from '../assets/images/products/milk.jpg';
import PaneerImg from '../assets/images/products/paneer.jpg';
import GheeImg from '../assets/images/products/buffalo_ghee.jpg';
import ButterImg from '../assets/images/products/organic_butter.jpg';
import YogurtImg from '../assets/images/products/greek_yogurt.jpg';
import CheeseImg from '../assets/images/products/cheddar_cheese.jpg';

// --- Exotic ---
import DragonImg from '../assets/images/products/dragon_fruit.jpg';
import AvocadoImg from '../assets/images/products/avocado.jpg';
import KiwiImg from '../assets/images/products/kiwi.jpg';
import BlueberryImg from '../assets/images/products/blueberries.jpg';
import MangosteenImg from '../assets/images/products/mangosteen.jpg';
import PassionImg from '../assets/images/products/passion_fruit.jpg';

// --- Herbs & Spices ---
import BasilImg from '../assets/images/products/basil_leaves.jpg';
import MintImg from '../assets/images/products/mint_leaves.jpg';
import RosemaryImg from '../assets/images/products/rosemary.jpg';
import CurryLeavesImg from '../assets/images/products/curry_leaves.jpg';
import ParsleyImg from '../assets/images/products/parsley.jpg';
import FreshCorianderImg from '../assets/images/products/fresh_coriander.jpg';
import BlackPepperImg from '../assets/images/products/black_pepper.jpg';
import CardamomImg from '../assets/images/products/cardamom.jpg';
import TurmericImg from '../assets/images/products/turmeric_powder.jpg';
import RedChilliPowderImg from '../assets/images/products/red_chilli_powder.jpg';
import CorianderPowderImg from '../assets/images/products/coriander_powder.jpg';
import CuminSeedsImg from '../assets/images/products/cumin_seeds.jpg';

// --- Seeds & Plants ---
import TomatoSeedsImg from '../assets/images/products/tomato_seeds.jpg';
import MarigoldSeedsImg from '../assets/images/products/marigold_seeds.jpg';
import CorianderSeedsImg from '../assets/images/products/coriander_seeds.jpg';
import AloeVeraImg from '../assets/images/products/aloe_vera.jpg';
import SnakePlantImg from '../assets/images/products/snake_plant.jpg';
import MoneyPlantImg from '../assets/images/products/money_plant.jpg';
import MangoSaplingImg from '../assets/images/products/farmer_mango_sapling.jpg';

// --- Organic Staples & Grains ---
import RolledOatsImg from '../assets/images/products/rolled_oats.jpg';
import QuinoaImg from '../assets/images/products/quinoa.jpg';
import HoneyImg from '../assets/images/products/organic_honey.jpg';
import JaggeryImg from '../assets/images/products/jaggery_powder.jpg';
import RockSaltImg from '../assets/images/products/rock_salt.jpg';
import CoconutOilImg from '../assets/images/products/coconut_oil.jpg';
import AppleCiderVinegarImg from '../assets/images/products/apple_cider_vinegar.jpg';
import BrownSugarImg from '../assets/images/products/brown_sugar.jpg';

// Known invalid, 404, or generic placeholder image URLs to replace with true item images
const GENERIC_SALAD_URL = "photo-1540420773420-3366772f4999";
const GENERIC_APPLE_URL = "photo-1619546813926-a78fa6372cd2";
const LAPTOP_CORIANDER_URL = "photo-1588872657578-7efd1f1555ed";
const BROKEN_GUAVA_404_URL = "photo-1536511135898-33230c14c502";
const BROKEN_GUAVA_ALT_URL = "photo-1535556116002-6281ff3e0f36";

export const KNOWN_INVALID_OR_PLACEHOLDER_PATTERNS = [
  GENERIC_SALAD_URL,
  GENERIC_APPLE_URL,
  LAPTOP_CORIANDER_URL,
  BROKEN_GUAVA_404_URL,
  BROKEN_GUAVA_ALT_URL,
  "via.placeholder.com",
];

// Category-specific high-quality fallback images
export const categoryFallbacks = {
  Vegetables: RomaTomatoes,
  Fruits: Bananas,
  Dairy: MilkImg,
  Grains: RolledOatsImg,
  Organic: HoneyImg,
  Seeds: TomatoSeedsImg,
  Spices: CardamomImg,
  Herbs: MintImg,
  Exotic: DragonImg,
  Other: RomaTomatoes,
};

/**
 * Returns a stable, verified Unsplash produce URL when a web URL is needed (e.g. database storage).
 */
export function getDefaultProduceWebUrl({ name = "", category = "" } = {}) {
  const n = (name || "").toLowerCase();
  const c = (category || "").toLowerCase();

  // Item-specific matches
  if (n.includes('tomato') || n.includes('tamatar')) return 'https://images.unsplash.com/photo-1592924357228-91a4daadcfea?q=80&w=600&auto=format&fit=crop';
  if (n.includes('potato') || n.includes('aloo')) return 'https://images.unsplash.com/photo-1518977676601-b53f82aba655?q=80&w=600&auto=format&fit=crop';
  if (n.includes('onion') || n.includes('pyaaz')) return 'https://images.unsplash.com/photo-1618512496248-a07fe83aa8cb?q=80&w=600&auto=format&fit=crop';
  if (n.includes('coriander') || n.includes('dhaniya') || n.includes('cilantro')) return 'https://images.unsplash.com/photo-1723810315254-e189f1294bff?q=80&w=600&auto=format&fit=crop';
  if (n.includes('guava') || n.includes('amrood')) return 'https://images.unsplash.com/photo-1561109430-e2fcfbf6aee9?q=80&w=600&auto=format&fit=crop';
  if (n.includes('mango') || n.includes('alphonso')) return 'https://images.unsplash.com/photo-1553279768-865429fa0078?q=80&w=600&auto=format&fit=crop';
  if (n.includes('apple')) return 'https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?q=80&w=600&auto=format&fit=crop';
  if (n.includes('orange') || n.includes('santra')) return 'https://images.unsplash.com/photo-1547514701-42782101795e?q=80&w=600&auto=format&fit=crop';
  if (n.includes('banana')) return 'https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?q=80&w=600&auto=format&fit=crop';

  // Category defaults
  if (c === 'fruits') return 'https://images.unsplash.com/photo-1619566636858-adf3ef46400b?q=80&w=600&auto=format&fit=crop';
  if (c === 'dairy') return 'https://images.unsplash.com/photo-1550583724-b2692b85b150?q=80&w=600&auto=format&fit=crop';
  if (c === 'grains') return 'https://images.unsplash.com/photo-1586201375761-83865001e31c?q=80&w=600&auto=format&fit=crop';
  if (c === 'organic') return 'https://images.unsplash.com/photo-1587049352846-4a222e784d38?q=80&w=600&auto=format&fit=crop';
  if (c === 'seeds') return 'https://images.unsplash.com/photo-1523348837708-15d4a09cfac2?q=80&w=600&auto=format&fit=crop';
  if (c === 'spices') return 'https://images.unsplash.com/photo-1596040033229-a9821ebd058d?q=80&w=600&auto=format&fit=crop';
  if (c === 'herbs') return 'https://images.unsplash.com/photo-1723810315254-e189f1294bff?q=80&w=600&auto=format&fit=crop';
  if (c === 'exotic') return 'https://images.unsplash.com/photo-1527325678964-54921661f888?q=80&w=600&auto=format&fit=crop';

  // General Vegetables fallback
  return 'https://images.unsplash.com/photo-1592924357228-91a4daadcfea?q=80&w=600&auto=format&fit=crop';
}

/**
 * Maps a product name and category to its accurate, dedicated image asset.
 * If the product already has a valid, non-placeholder custom image, that image is preserved.
 *
 * @param {Object} product - Product object containing name, category, and images array
 * @returns {string} - Resolved image URL or asset import
 */
export function resolveProductImage(product) {
  if (!product) return categoryFallbacks.Vegetables;

  const rawImage = Array.isArray(product.images) && product.images.length > 0 ? product.images[0] : product.img || product.image;

  // If the image is a valid, non-placeholder custom URL, use it
  const isInvalidOrPlaceholder = typeof rawImage === 'string' && (
    KNOWN_INVALID_OR_PLACEHOLDER_PATTERNS.some(pat => rawImage.includes(pat))
  );

  if (rawImage && typeof rawImage === 'string' && !isInvalidOrPlaceholder) {
    return rawImage;
  }

  const name = (product.name || '').toLowerCase();
  const category = (product.category || '').toLowerCase();

  // 1. VEGETABLES
  if (name.includes('tomato') || name.includes('tamatar')) return RomaTomatoes;
  if (name.includes('onion') || name.includes('pyaaz')) return RedOnions;
  if (name.includes('new potato')) return NewPotatoes;
  if (name.includes('potato') || name.includes('aloo')) return Potato;
  if (name.includes('carrot') || name.includes('gajar')) return Carrots;
  if (name.includes('bell pepper') || name.includes('capsicum') || name.includes('shimla mirch')) return BellPaper;
  if (name.includes('bitter gourd') || name.includes('karela')) return BitterGourd;
  if (name.includes('cauliflower') || name.includes('gobi') || name.includes('gobhi')) return Cauliflower;
  if (name.includes('okra') || name.includes('bhindi')) return Okra;
  if (name.includes('eggplant') || name.includes('brinjal') || name.includes('baingan')) return PurpleEggplant;
  if (name.includes('green bean') || name.includes('phali') || name.includes('french bean')) return GreenBeans;
  if (name.includes('ginger') || name.includes('adrak')) return Ginger;
  if (name.includes('garlic') || name.includes('lehsun')) return Garlic;
  if (name.includes('spinach') || name.includes('palak')) return BabySpanich;
  if (name.includes('chili') || name.includes('chilli') || name.includes('mirch')) return Chili;
  if (name.includes('cucumber') || name.includes('kheera')) return Cucumber;
  if (name.includes('cabbage') || name.includes('patta gobi')) return Cabbage;
  if (name.includes('sweet corn') || name.includes('corn') || name.includes('bhutta')) return SweetCorn;
  if (name.includes('beetroot') || name.includes('chukandar')) return Beetroot;
  if (name.includes('radish') || name.includes('mooli')) return Radish;
  if (name.includes('ridge gourd') || name.includes('torai')) return RidgeGourd;
  if (name.includes('spring onion') || name.includes('hara pyaaz')) return SpringOnion;
  if (name.includes('pumpkin') || name.includes('kaddu')) return Pumpkin;
  if (name.includes('mushroom') || name.includes('khumb')) return Mushrooms;
  if (name.includes('yam') || name.includes('jimikand')) return Yam;
  if (name.includes('taro') || name.includes('arbi')) return Taro;
  if (name.includes('asparagus') || name.includes('shatavari')) return Asparagus;
  if (name.includes('artichoke')) return Artichoke;
  if (name.includes('celery')) return Celery;
  if (name.includes('leek')) return Leeks;
  if (name.includes('kale')) return Kale;
  if (name.includes('turnip') || name.includes('shalgam')) return Turnip;
  if (name.includes('watercress')) return Watercress;
  if (name.includes('mustard green') || name.includes('sarson')) return MustardGreens;
  if (name.includes('collard') || name.includes('haak')) return CollardGreens;
  if (name.includes('endive')) return Endive;
  if (name.includes('fennel')) return Fennel;
  if (name.includes('horseradish')) return Horseradish;
  if (name.includes('kohlrabi')) return Kohlrabi;
  if (name.includes('lettuce')) return Lettuce;
  if (name.includes('snow pea')) return SnowPeas;
  if (name.includes('zucchini')) return Zucchini;
  if (name.includes('arugula') || name.includes('rocket')) return Arugula;
  if (name.includes('raw banana') || name.includes('kaccha kela')) return RawBanana;
  if (name.includes('drumstick') || name.includes('sahjan')) return Drumstick;
  if (name.includes('cluster bean') || name.includes('gwar phali')) return ClusterBeans;
  if (name.includes('snake gourd') || name.includes('chichinda')) return SnakeGourd;
  if (name.includes('pointed gourd') || name.includes('parwal')) return PointedGourd;

  // 2. FRUITS
  if (name.includes('mango') || name.includes('alphonso') || name.includes('hapus')) {
    return 'https://images.unsplash.com/photo-1553279768-865429fa0078?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('apple') || name.includes('kashmir') || name.includes('gala')) {
    return 'https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('orange') || name.includes('santra') || name.includes('nagpur')) {
    return 'https://images.unsplash.com/photo-1547514701-42782101795e?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('banana')) return Bananas;
  if (name.includes('pomegranate') || name.includes('anaar')) return Pomegranate;
  if (name.includes('grape')) {
    return 'https://images.unsplash.com/photo-1596363505729-4190a9506133?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('papaya') || name.includes('papita')) {
    return 'https://images.unsplash.com/photo-1517282009859-f000ec3b26fe?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('guava') || name.includes('amrood')) {
    return 'https://images.unsplash.com/photo-1561109430-e2fcfbf6aee9?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('strawberr')) {
    return 'https://images.unsplash.com/photo-1464965911861-746a04b4bca6?q=80&w=600&auto=format&fit=crop';
  }

  // 3. DAIRY
  if (name.includes('milk')) return MilkImg;
  if (name.includes('paneer')) return PaneerImg;
  if (name.includes('ghee')) return GheeImg;
  if (name.includes('butter')) return ButterImg;
  if (name.includes('dahi') || name.includes('curd') || name.includes('yogurt')) return YogurtImg;
  if (name.includes('cheese')) return CheeseImg;

  // 4. EXOTIC
  if (name.includes('dragon fruit') || name.includes('kamalam')) return DragonImg;
  if (name.includes('avocado')) return AvocadoImg;
  if (name.includes('kiwi')) return KiwiImg;
  if (name.includes('blueberr')) return BlueberryImg;
  if (name.includes('mangosteen')) return MangosteenImg;
  if (name.includes('passion fruit')) return PassionImg;

  // 5. HERBS & SPICES
  if (name.includes('basil') || name.includes('tulsi')) return BasilImg;
  if (name.includes('mint') || name.includes('pudina')) return MintImg;
  if (name.includes('rosemary')) return RosemaryImg;
  if (name.includes('curry leave')) return CurryLeavesImg;
  if (name.includes('parsley')) return ParsleyImg;
  if (name.includes('coriander powder')) return CorianderPowderImg;
  if (name.includes('coriander seed')) return CorianderSeedsImg;
  if (name.includes('coriander') || name.includes('dhaniya') || name.includes('cilantro')) return FreshCorianderImg || Coriander;
  if (name.includes('saffron') || name.includes('kesar')) {
    return 'https://images.unsplash.com/photo-1599940824399-b87987ceb72a?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('black pepper')) return BlackPepperImg;
  if (name.includes('cardamom') || name.includes('elaichi')) return CardamomImg;
  if (name.includes('turmeric') || name.includes('haldi')) return TurmericImg;
  if (name.includes('chilli powder') || name.includes('red chili')) return RedChilliPowderImg;
  if (name.includes('cumin') || name.includes('jeera')) return CuminSeedsImg;

  // 6. SEEDS & PLANTS
  if (name.includes('tomato seed')) return TomatoSeedsImg;
  if (name.includes('marigold seed')) return MarigoldSeedsImg;
  if (name.includes('aloe vera')) return AloeVeraImg;
  if (name.includes('snake plant')) return SnakePlantImg;
  if (name.includes('money plant')) return MoneyPlantImg;
  if (name.includes('mango sapling')) return MangoSaplingImg;
  if (name.includes('basmati seed')) {
    return 'https://images.unsplash.com/photo-1586201375761-83865001e31c?q=80&w=600&auto=format&fit=crop';
  }

  // 7. GRAINS & ORGANIC STAPLES
  if (name.includes('basmati') || name.includes('rice')) {
    return 'https://images.unsplash.com/photo-1586201375761-83865001e31c?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('wheat') || name.includes('atta')) {
    return 'https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('moong dal')) {
    return 'https://images.unsplash.com/photo-1585994192701-7756b50001b3?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('toor') || name.includes('arhar')) {
    return 'https://images.unsplash.com/photo-1515543237350-b3eea1ec8082?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('oat')) return RolledOatsImg;
  if (name.includes('quinoa')) return QuinoaImg;
  if (name.includes('honey')) return HoneyImg;
  if (name.includes('jaggery') || name.includes('gud')) return JaggeryImg;
  if (name.includes('salt')) return RockSaltImg;
  if (name.includes('coconut oil')) return CoconutOilImg;
  if (name.includes('mustard oil')) {
    return 'https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?q=80&w=600&auto=format&fit=crop';
  }
  if (name.includes('vinegar')) return AppleCiderVinegarImg;
  if (name.includes('sugar')) return BrownSugarImg;
  if (name.includes('millet') || name.includes('bajra')) {
    return 'https://images.unsplash.com/photo-1543362906-acfc16c67564?q=80&w=600&auto=format&fit=crop';
  }

  // Category-based fallback
  const normalizedCategory = Object.keys(categoryFallbacks).find(
    c => c.toLowerCase() === category
  );
  if (normalizedCategory && categoryFallbacks[normalizedCategory]) {
    return categoryFallbacks[normalizedCategory];
  }

  return categoryFallbacks.Vegetables;
}
