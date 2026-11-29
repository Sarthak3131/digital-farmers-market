import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function DairyProducts() {
  return (
    <CatalogLayout
      fixedCategory="Dairy"
      title="Farm Fresh Dairy"
      subtitle="Ethically sourced farm milk, organic buffalo ghee, traditional paneer, and rich butter."
      icon="🥛"
      showCategoryTabs={false}
    />
  );
}
