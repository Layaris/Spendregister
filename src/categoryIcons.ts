// Icone delle sottocategorie predefinite e dei conti. Le categorie create a mano tengono l'icona del loro gruppo.

const CHILD: Record<string, string> = {
  cat_food_groceries: 'basket', cat_food_fastfood: 'burger', cat_food_delivery: 'box', cat_food_bar: 'coffee', cat_food_drinks: 'glass',
  cat_home_rent: 'key', cat_home_energy: 'bulb', cat_home_water: 'drop', cat_home_gas: 'flame', cat_home_internet: 'wifi', cat_home_maintenance: 'wrench', cat_home_cleaning: 'washer', cat_home_condo: 'building',
  cat_transport_taxi: 'taxi', cat_transport_public: 'bus', cat_transport_flights: 'plane', cat_transport_train: 'train', cat_transport_ferry: 'boat',
  cat_vehicle_fuel: 'fuel', cat_vehicle_charging: 'plug', cat_vehicle_rent: 'key', cat_vehicle_maintenance: 'wrench', cat_vehicle_parking: 'parking', cat_vehicle_insurance: 'verified',
  cat_shop_clothes: 'shirt', cat_shop_electronics: 'laptop', cat_shop_home: 'sofa', cat_shop_hobby: 'palette',
  cat_subs_streaming: 'play', cat_subs_dating: 'love', cat_subs_games: 'gamepad', cat_subs_cloud: 'cloud', cat_subs_shopping: 'bag', cat_subs_phone: 'phone',
  cat_health_pharmacy: 'pill', cat_health_dentist: 'tooth', cat_health_optician: 'glasses', cat_health_insurance: 'verified',
  cat_care_hair: 'scissors', cat_care_cosmetics: 'bottle', cat_care_spa: 'leaf', cat_care_fitness: 'dumbbell',
  cat_fun_going_out: 'glass', cat_fun_activities: 'mountain', cat_fun_games: 'gamepad',
  cat_travel_hotel: 'bed', cat_travel_activities: 'mountain', cat_travel_visa: 'passport',
  cat_edu_courses: 'cap', cat_edu_school: 'cap',
  cat_work_cowork: 'building', cat_work_ai: 'sparkle', cat_work_software: 'laptop', cat_work_hosting: 'cloud', cat_work_equipment: 'wrench',
  cat_fin_fees: 'list', cat_fin_atm: 'cash', cat_fin_loans: 'coins', cat_fin_insurance: 'verified', cat_fin_fines: 'warn',
  cat_family_school: 'cap',
  cat_gifts_charity: 'love',
  cat_pets_vet: 'health',
  cat_income_salary: 'moneybag', cat_income_freelance: 'briefcase', cat_income_refund: 'repeat', cat_income_gifts: 'gift', cat_income_interest: 'growth', cat_income_bank: 'bank', cat_income_crypto: 'coins', cat_income_sales: 'tag', cat_income_rent: 'key',
};

/** L'icona di una categoria: quella della sottocategoria predefinita, altrimenti quella salvata (del gruppo). */
export const categoryIcon = (id: string | null | undefined, icon: string) => (id && CHILD[id.split('~')[0]]) || icon;

/** L'icona di un conto: il nome dice più del tipo, che quasi sempre è quello generico. */
export function accountIcon({ type, name }: { type: string; name: string }) {
  if (type === 'card' || type === 'bank') return type;
  if (type === 'savings' || /deposit|risparm|saving/i.test(name)) return 'piggy';
  if (type === 'investment' || /invest|broker|\betf\b/i.test(name)) return 'growth';
  if (/contant|\bcash\b|tunai/i.test(name)) return 'cash';
  return /\bcart[ae]\b|\bcard\b/i.test(name) ? 'card' : 'bank';
}
